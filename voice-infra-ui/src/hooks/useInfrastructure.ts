import { useState, useEffect, useCallback } from 'react';
import type { InfraNode, InfraEdge, HealthStatus, DashboardStats } from '../types';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:9090';
const USE_MOCK = import.meta.env.VITE_USE_MOCK_DATA === 'true'; // Default to real API

// Initial infrastructure topology
const initialNodes: InfraNode[] = [
  {
    id: 'twilio',
    name: 'Twilio PSTN',
    type: 'pstn',
    status: 'unknown',
    environment: 'external',
    description: 'Twilio telephony gateway for inbound/outbound calls',
    healthEndpoint: '/health/ready',
  },
  {
    id: 'livekit-sip',
    name: 'LiveKit SIP',
    type: 'sip',
    status: 'unknown',
    environment: 'aws',
    description: 'SIP bridge for call routing to LiveKit rooms',
    canRestart: true,
  },
  {
    id: 'livekit',
    name: 'LiveKit Server',
    type: 'livekit',
    status: 'unknown',
    environment: 'aws',
    description: 'Real-time audio/video infrastructure',
    canRestart: true,
  },
  {
    id: 'redis',
    name: 'Redis',
    type: 'redis',
    status: 'unknown',
    environment: 'aws',
    description: 'In-memory state store for active calls',
    canRestart: true,
  },
  {
    id: 'mongodb',
    name: 'MongoDB',
    type: 'mongodb',
    status: 'unknown',
    environment: 'aws',
    description: 'Persistent storage for call history',
    canRestart: true,
  },
  {
    id: 'graphql',
    name: 'Apollo Server',
    type: 'graphql',
    status: 'unknown',
    environment: 'aws',
    description: 'GraphQL API server',
    canRestart: true,
    canStop: true,
  },
  {
    id: 'agent-worker',
    name: 'Agent Worker',
    type: 'worker',
    status: 'unknown',
    environment: 'aws',
    description: 'Voice agent processing worker',
    canRestart: true,
    canStop: true,
  },
  {
    id: 'supervisor',
    name: 'Supervisor',
    type: 'supervisor',
    status: 'unknown',
    environment: 'aws',
    description: 'Agent worker process supervisor',
    canRestart: true,
  },
  {
    id: 'minio',
    name: 'MinIO / S3',
    type: 's3',
    status: 'unknown',
    environment: 'aws',
    description: 'Object storage for recordings',
  },
  {
    id: 'deepgram',
    name: 'Deepgram STT',
    type: 'stt',
    status: 'unknown',
    environment: 'external',
    description: 'Speech-to-text provider',
  },
  {
    id: 'cartesia',
    name: 'Cartesia TTS',
    type: 'tts',
    status: 'unknown',
    environment: 'external',
    description: 'Text-to-speech provider',
  },
  {
    id: 'groq',
    name: 'Groq LLM',
    type: 'llm',
    status: 'unknown',
    environment: 'external',
    description: 'Fast LLM inference (Qwen)',
  },
  {
    id: 'anthropic',
    name: 'Claude LLM',
    type: 'llm',
    status: 'unknown',
    environment: 'external',
    description: 'Complex reasoning LLM (Claude)',
  },
  {
    id: 'llm-router',
    name: 'LLM Router',
    type: 'router',
    status: 'unknown',
    environment: 'aws',
    description: 'Routes to Qwen (fast) or Claude (complex)',
  },
  {
    id: 'batch-processor',
    name: 'Batch Processor',
    type: 'worker',
    status: 'unknown',
    environment: 'aws',
    description: 'Outbound call orchestration',
    canRestart: true,
  },
  {
    id: 'call-queue',
    name: 'Call Queue',
    type: 'queue',
    status: 'unknown',
    environment: 'aws',
    description: 'Pending/retry call queue (Redis + MongoDB)',
  },
  {
    id: 'retry-engine',
    name: 'Retry Engine',
    type: 'service',
    status: 'unknown',
    environment: 'aws',
    description: 'Smart retry logic with escalation',
  },
  {
    id: 'alerting',
    name: 'Alerting',
    type: 'service',
    status: 'unknown',
    environment: 'external',
    description: 'Slack/Discord notifications',
  },
  {
    id: 'langfuse',
    name: 'Langfuse',
    type: 'observability',
    status: 'unknown',
    environment: 'aws',
    description: 'LLM observability and tracing',
    healthEndpoint: 'http://100.48.189.218:3000/api/public/health',
  },
];

const initialEdges: InfraEdge[] = [
  // Telephony flow
  { id: 'twilio-sip', source: 'twilio', target: 'livekit-sip', status: 'disconnected', label: 'SIP' },
  { id: 'sip-livekit', source: 'livekit-sip', target: 'livekit', status: 'disconnected', label: 'Room' },
  { id: 'livekit-worker', source: 'livekit', target: 'agent-worker', status: 'disconnected', label: 'Audio' },

  // Agent management
  { id: 'supervisor-worker', source: 'supervisor', target: 'agent-worker', status: 'disconnected', label: 'Manage' },
  { id: 'supervisor-alerting', source: 'supervisor', target: 'alerting', status: 'disconnected', label: 'Alerts' },

  // Agent -> Services
  { id: 'worker-redis', source: 'agent-worker', target: 'redis', status: 'disconnected', label: 'State' },
  { id: 'worker-deepgram', source: 'agent-worker', target: 'deepgram', status: 'disconnected', label: 'STT' },
  { id: 'worker-cartesia', source: 'agent-worker', target: 'cartesia', status: 'disconnected', label: 'TTS' },
  { id: 'worker-llmrouter', source: 'agent-worker', target: 'llm-router', status: 'disconnected', label: 'LLM' },
  { id: 'worker-langfuse', source: 'agent-worker', target: 'langfuse', status: 'disconnected', label: 'Traces' },
  { id: 'worker-mongodb', source: 'agent-worker', target: 'mongodb', status: 'disconnected', label: 'Persist' },
  { id: 'worker-minio', source: 'agent-worker', target: 'minio', status: 'disconnected', label: 'Upload' },

  // LLM Router -> Providers
  { id: 'router-groq', source: 'llm-router', target: 'groq', status: 'disconnected', label: 'Fast' },
  { id: 'router-anthropic', source: 'llm-router', target: 'anthropic', status: 'disconnected', label: 'Complex' },

  // Outbound call system
  { id: 'batch-queue', source: 'batch-processor', target: 'call-queue', status: 'disconnected', label: 'Dequeue' },
  { id: 'batch-livekit', source: 'batch-processor', target: 'livekit', status: 'disconnected', label: 'SIP Call' },
  { id: 'queue-redis', source: 'call-queue', target: 'redis', status: 'disconnected', label: 'State' },
  { id: 'queue-mongodb', source: 'call-queue', target: 'mongodb', status: 'disconnected', label: 'Persist' },
  { id: 'retry-queue', source: 'retry-engine', target: 'call-queue', status: 'disconnected', label: 'Retry' },

  // Dashboard
  { id: 'graphql-redis', source: 'graphql', target: 'redis', status: 'disconnected', label: 'Query' },
  { id: 'graphql-mongodb', source: 'graphql', target: 'mongodb', status: 'disconnected', label: 'Query' },

  // Storage
  { id: 'livekit-minio', source: 'livekit', target: 'minio', status: 'disconnected', label: 'Egress' },
];

export function useInfrastructure() {
  const [nodes, setNodes] = useState<InfraNode[]>(initialNodes);
  const [edges, setEdges] = useState<InfraEdge[]>(initialEdges);
  const [healthStatus, setHealthStatus] = useState<HealthStatus | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastChecked, setLastChecked] = useState<string | null>(null);

  const fetchHealth = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    // Use mock data for now
    if (USE_MOCK) {
      // All services shown as online - update as needed for your local setup
      const mockStatuses: Record<string, 'online' | 'offline' | 'degraded'> = {
        twilio: 'online',
        'livekit-sip': 'online',
        livekit: 'online',
        redis: 'online',
        mongodb: 'online',
        graphql: 'online',
        'agent-worker': 'online',
        supervisor: 'online',
        minio: 'online',
        deepgram: 'online',
        cartesia: 'online',
        groq: 'online',
        anthropic: 'online',
        'llm-router': 'online',
        'batch-processor': 'online',
        'call-queue': 'online',
        'retry-engine': 'online',
        alerting: 'online',
        langfuse: 'online',
      };

      setNodes((prevNodes) =>
        prevNodes.map((node) => ({
          ...node,
          status: mockStatuses[node.id] || 'unknown',
          latency: mockStatuses[node.id] === 'online' ? Math.floor(Math.random() * 50) + 10 : undefined,
        }))
      );

      setEdges((prevEdges) =>
        prevEdges.map((edge) => {
          const sourceStatus = mockStatuses[edge.source];
          const targetStatus = mockStatuses[edge.target];
          if (sourceStatus === 'online' && targetStatus === 'online') {
            return { ...edge, status: 'connected' };
          } else if (sourceStatus === 'offline' || targetStatus === 'offline') {
            return { ...edge, status: 'disconnected' };
          }
          return { ...edge, status: 'degraded' };
        })
      );

      setHealthStatus({
        overall: 'healthy',
        timestamp: new Date().toISOString(),
        components: {
          mongodb: { status: 'ok', latency: 12 },
          redis: { status: 'ok', latency: 3 },
          livekit: { status: 'ok', latency: 25 },
          stt: { status: 'ok', latency: 45, provider: 'deepgram' },
          tts: { status: 'ok', latency: 38, provider: 'cartesia' },
          llm: { status: 'ok', latency: 52, provider: 'groq' },
          twilio: { status: 'ok' },
          anthropic: { status: 'ok', latency: 120, provider: 'anthropic' },
          langfuse: { status: 'ok', latency: 85 },
          queue: { status: 'ok', pending: 5, retry: 2, inProgress: 1 },
        },
      });

      setLastChecked(new Date().toISOString());
      setIsLoading(false);
      return;
    }

    try {
      const response = await fetch(`${API_URL}/health/ready`, {
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data: HealthStatus = await response.json();

      setHealthStatus(data);
      setLastChecked(data.timestamp);

      // Update nodes based on health status
      setNodes((prevNodes) =>
        prevNodes.map((node) => {
          const componentMap: Record<string, keyof HealthStatus['components']> = {
            mongodb: 'mongodb',
            redis: 'redis',
            livekit: 'livekit',
            'livekit-sip': 'livekit',
            deepgram: 'stt',
            cartesia: 'tts',
            groq: 'llm',
            twilio: 'twilio',
            anthropic: 'anthropic',
            langfuse: 'langfuse',
            'call-queue': 'queue',
          };

          const componentKey = componentMap[node.id];
          if (componentKey && data.components[componentKey]) {
            const health = data.components[componentKey];
            return {
              ...node,
              status: health.status === 'ok' ? 'online' : health.status === 'degraded' ? 'degraded' : 'offline',
              latency: health.latency,
              lastChecked: data.timestamp,
            };
          }

          // For nodes without direct health mapping, mark as online if server is healthy
          if (['graphql', 'agent-worker', 'supervisor', 'minio', 'batch-processor', 'llm-router', 'retry-engine', 'alerting'].includes(node.id)) {
            return {
              ...node,
              status: data.overall === 'unhealthy' ? 'degraded' : 'online',
              lastChecked: data.timestamp,
            };
          }

          return node;
        })
      );

      // Update edges based on component health
      setEdges((prevEdges) =>
        prevEdges.map((edge) => {
          const sourceNode = nodes.find((n) => n.id === edge.source);
          const targetNode = nodes.find((n) => n.id === edge.target);

          if (sourceNode?.status === 'online' && targetNode?.status === 'online') {
            return { ...edge, status: 'connected' };
          } else if (sourceNode?.status === 'offline' || targetNode?.status === 'offline') {
            return { ...edge, status: 'disconnected' };
          } else {
            return { ...edge, status: 'degraded' };
          }
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch health status');

      // Mark all nodes as unknown on error
      setNodes((prevNodes) =>
        prevNodes.map((node) => ({
          ...node,
          status: 'unknown',
        }))
      );
    } finally {
      setIsLoading(false);
    }
  }, [nodes]);

  const restartService = useCallback(async (nodeId: string) => {
    try {
      const response = await fetch(`${API_URL}/admin/restart/${nodeId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to restart ${nodeId}`);
      }

      // Refresh health after restart
      setTimeout(fetchHealth, 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restart service');
    }
  }, [fetchHealth]);

  const stopService = useCallback(async (nodeId: string) => {
    try {
      const response = await fetch(`${API_URL}/admin/stop/${nodeId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to stop ${nodeId}`);
      }

      // Update node status
      setNodes((prevNodes) =>
        prevNodes.map((node) =>
          node.id === nodeId ? { ...node, status: 'offline' } : node
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stop service');
    }
  }, []);

  // Initial fetch and polling
  useEffect(() => {
    fetchHealth();
    const interval = setInterval(fetchHealth, 30000); // Poll every 30 seconds
    return () => clearInterval(interval);
  }, []);

  // Mock stats for now
  useEffect(() => {
    setStats({
      activeWorkers: 1,
      activeCalls: 0,
      totalCallsToday: 0,
      uptime: 3600,
      errorRate: 0,
    });
  }, []);

  return {
    nodes,
    edges,
    healthStatus,
    stats,
    isLoading,
    error,
    lastChecked,
    refresh: fetchHealth,
    restartService,
    stopService,
  };
}
