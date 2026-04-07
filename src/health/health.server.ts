import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { getHealthStatus, type HealthStatus } from './health.service.js';
import { logger } from '../observability/logger.js';

const healthLogger = logger.child({ module: 'health-server' });

let activeCallsCount = 0;
let workerMemory = 0;

export function updateHealthMetrics(activeCalls: number, memory: number): void {
  activeCallsCount = activeCalls;
  workerMemory = memory;
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(data, null, 2));
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = req.url || '/';

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  switch (url) {
    case '/':
    case '/health': {
      sendJson(res, 200, {
        status: 'ok',
        timestamp: new Date().toISOString(),
      });
      break;
    }

    case '/health/ready': {
      try {
        const health = await getHealthStatus();
        const statusCode = health.overall === 'unhealthy' ? 503 : 200;
        sendJson(res, statusCode, health);
      } catch (error) {
        healthLogger.error({ error }, 'Health check failed');
        sendJson(res, 503, {
          overall: 'unhealthy',
          timestamp: new Date().toISOString(),
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
      break;
    }

    case '/health/live': {
      // Simple liveness check - just return ok
      sendJson(res, 200, {
        status: 'ok',
        timestamp: new Date().toISOString(),
        activeCalls: activeCallsCount,
        memoryMB: Math.round(workerMemory / 1024 / 1024),
      });
      break;
    }

    case '/health/queue': {
      // Queue stats endpoint
      try {
        const health = await getHealthStatus();
        const queue = health.components.queue;
        sendJson(res, 200, {
          status: queue?.status || 'unknown',
          timestamp: new Date().toISOString(),
          pending: queue?.pending || 0,
          retry: queue?.retry || 0,
          inProgress: queue?.inProgress || 0,
        });
      } catch (error) {
        healthLogger.error({ error }, 'Queue check failed');
        sendJson(res, 500, {
          status: 'error',
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
      break;
    }

    case '/metrics': {
      // Simple metrics in Prometheus format
      const health = await getHealthStatus();
      const queue = health.components.queue;
      const metrics = [
        '# HELP voice_infra_up Whether the service is up',
        '# TYPE voice_infra_up gauge',
        `voice_infra_up ${health.overall === 'unhealthy' ? 0 : 1}`,
        '',
        '# HELP voice_infra_active_calls Number of active calls',
        '# TYPE voice_infra_active_calls gauge',
        `voice_infra_active_calls ${activeCallsCount}`,
        '',
        '# HELP voice_infra_uptime_seconds Uptime in seconds',
        '# TYPE voice_infra_uptime_seconds counter',
        `voice_infra_uptime_seconds ${health.uptime}`,
        '',
        '# HELP voice_infra_queue_pending Pending calls in queue',
        '# TYPE voice_infra_queue_pending gauge',
        `voice_infra_queue_pending ${queue?.pending || 0}`,
        '',
        '# HELP voice_infra_queue_retry Calls in retry queue',
        '# TYPE voice_infra_queue_retry gauge',
        `voice_infra_queue_retry ${queue?.retry || 0}`,
        '',
        '# HELP voice_infra_queue_in_progress Calls currently in progress',
        '# TYPE voice_infra_queue_in_progress gauge',
        `voice_infra_queue_in_progress ${queue?.inProgress || 0}`,
        '',
        '# HELP voice_infra_component_status Component health status (1=ok, 0=error)',
        '# TYPE voice_infra_component_status gauge',
        ...Object.entries(health.components).map(
          ([name, c]) => `voice_infra_component_status{component="${name}"} ${c.status === 'ok' ? 1 : 0}`
        ),
        '',
      ].join('\n');

      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(metrics);
      break;
    }

    default: {
      sendJson(res, 404, { error: 'Not found' });
    }
  }
}

export function startHealthServer(port: number = 9090): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      handleRequest(req, res).catch((error) => {
        healthLogger.error({ error }, 'Request handler error');
        sendJson(res, 500, { error: 'Internal server error' });
      });
    });

    server.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        healthLogger.warn({ port }, 'Health server port in use, trying next port');
        server.listen(port + 1, '0.0.0.0');
      } else {
        reject(error);
      }
    });

    server.listen(port, '0.0.0.0', () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      healthLogger.info({ port: actualPort }, 'Health server started');
      resolve();
    });
  });
}
