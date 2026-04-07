export type NodeStatus = 'online' | 'offline' | 'degraded' | 'unknown';
export type NodeEnvironment = 'local' | 'aws' | 'external';

export interface InfraNode {
  id: string;
  name: string;
  type: NodeType;
  status: NodeStatus;
  environment: NodeEnvironment;
  description: string;
  latency?: number;
  lastChecked?: string;
  metrics?: Record<string, number | string>;
  canRestart?: boolean;
  canStop?: boolean;
  healthEndpoint?: string;
}

export type NodeType =
  | 'pstn'
  | 'sip'
  | 'livekit'
  | 'redis'
  | 'mongodb'
  | 'graphql'
  | 'worker'
  | 'supervisor'
  | 's3'
  | 'stt'
  | 'tts'
  | 'llm'
  | 'queue'
  | 'service'
  | 'router'
  | 'observability';

export interface InfraEdge {
  id: string;
  source: string;
  target: string;
  status: 'connected' | 'disconnected' | 'degraded';
  label?: string;
  animated?: boolean;
}

export interface HealthStatus {
  overall: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  components: {
    mongodb: ComponentHealth;
    redis: ComponentHealth;
    livekit: ComponentHealth;
    stt: ComponentHealth;
    tts: ComponentHealth;
    llm: ComponentHealth;
    twilio?: ComponentHealth;
    anthropic?: ComponentHealth;
    langfuse?: ComponentHealth;
    queue?: ComponentHealth & { pending?: number; retry?: number; inProgress?: number };
  };
}

export interface ComponentHealth {
  status: 'ok' | 'error' | 'degraded';
  latency?: number;
  message?: string;
  provider?: string;
}

export interface DashboardStats {
  activeWorkers: number;
  activeCalls: number;
  totalCallsToday: number;
  uptime: number;
  errorRate: number;
  queuePending?: number;
  queueRetry?: number;
  queueInProgress?: number;
}
