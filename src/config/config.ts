import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  // LiveKit
  LIVEKIT_URL: z.string().url(),
  LIVEKIT_API_KEY: z.string().min(1),
  LIVEKIT_API_SECRET: z.string().min(1),
  LIVEKIT_SIP_TRUNK_ID: z.string().optional(),
  LIVEKIT_SIP_DISPATCH_RULE_ID: z.string().optional(),

  // Outbound SIP
  SIP_OUTBOUND_TRUNK_ID: z.string().optional(),
  SIP_OUTBOUND_NUMBER: z.string().optional(),

  // Batch Processing
  BATCH_SIZE: z.coerce.number().default(25),
  MAX_CONCURRENT_CALLS: z.coerce.number().default(5),
  BATCH_INTERVAL_MS: z.coerce.number().default(60000),

  // Call Windows
  CALL_WINDOW_START: z.string().default('09:00'),
  CALL_WINDOW_END: z.string().default('20:00'),
  CALL_TIMEZONE: z.string().default('America/New_York'),

  // Retry Limits
  MAX_DAILY_ATTEMPTS_PER_PATIENT: z.coerce.number().default(3),
  MAX_TOTAL_DAILY_CALLS: z.coerce.number().default(500),
  MAX_TOTAL_DAILY_RETRIES: z.coerce.number().default(500),

  // Deepgram
  DEEPGRAM_API_KEY: z.string().min(1),

  // NVIDIA Riva (optional fallback)
  NVIDIA_RIVA_URL: z.string().url().optional(),
  NVIDIA_RIVA_API_KEY: z.string().optional(),

  // Cartesia
  CARTESIA_API_KEY: z.string().min(1),
  CARTESIA_VOICE_ID: z.string().default('f9836c6e-a0bd-460e-9d3c-f7299fa60f94'),

  // Rime AI TTS (optional - alternative to Cartesia)
  RIME_API_KEY: z.string().optional(),
  RIME_SPEAKER: z.string().default('cove'),
  RIME_MODEL: z.enum(['arcana', 'mistv2']).default('mistv2'),

  // TTS Provider selection
  TTS_PROVIDER: z.enum(['cartesia', 'rime']).default('cartesia'),

  // Anthropic (optional - only needed if using Claude directly)
  ANTHROPIC_API_KEY: z.string().min(1).optional(),

  // Groq (for fast Qwen inference)
  GROQ_API_KEY: z.string().min(1),

  // Twilio (optional - only needed for main server, not agent worker)
  TWILIO_ACCOUNT_SID: z.string().min(1).optional(),
  TWILIO_AUTH_TOKEN: z.string().min(1).optional(),
  TWILIO_PHONE_NUMBER: z.string().min(1).optional(),
  TWILIO_SIP_DOMAIN: z.string().optional(),

  // Redis
  REDIS_URL: z.string().url().default('redis://localhost:6379'),

  // MongoDB
  MONGODB_URL: z.string().url().default('mongodb://localhost:27017/clinicamind'),

  // S3/MinIO (optional - only needed for recording storage)
  S3_ENDPOINT: z.string().url().default('http://localhost:9000'),
  S3_ACCESS_KEY: z.string().min(1).optional(),
  S3_SECRET_KEY: z.string().min(1).optional(),
  S3_BUCKET: z.string().default('recordings'),
  S3_REGION: z.string().default('us-east-1'),

  // Backend
  BACKEND_URL: z.string().url().default('http://localhost:3000'),
  BACKEND_API_KEY: z.string().optional(),

  // Observability
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  METRICS_PORT: z.coerce.number().default(9090),

  // Alerting
  SLACK_WEBHOOK_URL: z.string().url().optional(),
  DISCORD_WEBHOOK_URL: z.string().url().optional(),
  ALERT_LATENCY_THRESHOLD_MS: z.coerce.number().default(3000),
  ALERT_ON_CRASH: z.enum(['true', 'false']).default('true'),
  ALERT_ON_CALL_FAILURE: z.enum(['true', 'false']).default('true'),

  // Pyannote Speaker Diarization (optional)
  PYANNOTE_API_KEY: z.string().optional(),
  PYANNOTE_MODE: z.enum(['cloud', 'self-hosted']).default('cloud'),
  PYANNOTE_SELF_HOSTED_URL: z.string().url().optional(),
});

export type EnvConfig = z.infer<typeof envSchema>;

let cachedConfig: Config | null = null;

export interface Config {
  env: EnvConfig['NODE_ENV'];
  livekit: {
    url: string;
    apiKey: string;
    apiSecret: string;
    sip: {
      trunkId?: string;
      dispatchRuleId?: string;
      outboundTrunkId?: string;
      outboundNumber?: string;
    };
  };
  batch: {
    batchSize: number;
    maxConcurrentCalls: number;
    batchIntervalMs: number;
  };
  callWindow: {
    start: string;
    end: string;
    timezone: string;
  };
  retryLimits: {
    maxDailyAttemptsPerPatient: number;
    maxTotalDailyCalls: number;
    maxTotalDailyRetries: number;
  };
  deepgram: {
    apiKey: string;
  };
  nvidiaRiva?: {
    url: string;
    apiKey?: string;
  };
  cartesia: {
    apiKey: string;
    voiceId: string;
  };
  rime?: {
    apiKey: string;
    speaker: string;
    model: 'arcana' | 'mistv2';
  };
  ttsProvider: 'cartesia' | 'rime';
  anthropic: {
    apiKey?: string;
  };
  groq: {
    apiKey: string;
  };
  twilio: {
    accountSid?: string;
    authToken?: string;
    phoneNumber?: string;
    sipDomain?: string;
  };
  redis: {
    url: string;
  };
  mongodb: {
    url: string;
  };
  s3: {
    endpoint: string;
    accessKey?: string;
    secretKey?: string;
    bucket: string;
    region: string;
  };
  backend: {
    url: string;
    apiKey?: string;
  };
  observability: {
    logLevel: EnvConfig['LOG_LEVEL'];
    metricsPort: number;
  };
  alerting: {
    slackWebhookUrl?: string;
    discordWebhookUrl?: string;
    latencyThresholdMs: number;
    alertOnCrash: boolean;
    alertOnCallFailure: boolean;
  };
  pyannote?: {
    apiKey: string;
    mode: 'cloud' | 'self-hosted';
    selfHostedUrl?: string;
  };
}

export function loadConfig(): Config {
  if (cachedConfig) {
    return cachedConfig;
  }

  const parsed = envSchema.safeParse(process.env);

  if (!parsed.success) {
    const errors = parsed.error.issues
      .map((e) => `  ${String(e.path.join('.'))}: ${e.message}`)
      .join('\n');
    throw new Error(`Configuration validation failed:\n${errors}`);
  }

  const env = parsed.data;

  const config: Config = {
    env: env.NODE_ENV,
    livekit: {
      url: env.LIVEKIT_URL,
      apiKey: env.LIVEKIT_API_KEY,
      apiSecret: env.LIVEKIT_API_SECRET,
      sip: {
        trunkId: env.LIVEKIT_SIP_TRUNK_ID,
        dispatchRuleId: env.LIVEKIT_SIP_DISPATCH_RULE_ID,
        outboundTrunkId: env.SIP_OUTBOUND_TRUNK_ID,
        outboundNumber: env.SIP_OUTBOUND_NUMBER,
      },
    },
    batch: {
      batchSize: env.BATCH_SIZE,
      maxConcurrentCalls: env.MAX_CONCURRENT_CALLS,
      batchIntervalMs: env.BATCH_INTERVAL_MS,
    },
    callWindow: {
      start: env.CALL_WINDOW_START,
      end: env.CALL_WINDOW_END,
      timezone: env.CALL_TIMEZONE,
    },
    retryLimits: {
      maxDailyAttemptsPerPatient: env.MAX_DAILY_ATTEMPTS_PER_PATIENT,
      maxTotalDailyCalls: env.MAX_TOTAL_DAILY_CALLS,
      maxTotalDailyRetries: env.MAX_TOTAL_DAILY_RETRIES,
    },
    deepgram: {
      apiKey: env.DEEPGRAM_API_KEY,
    },
    nvidiaRiva: env.NVIDIA_RIVA_URL
      ? {
          url: env.NVIDIA_RIVA_URL,
          apiKey: env.NVIDIA_RIVA_API_KEY,
        }
      : undefined,
    cartesia: {
      apiKey: env.CARTESIA_API_KEY,
      voiceId: env.CARTESIA_VOICE_ID,
    },
    rime: env.RIME_API_KEY
      ? {
          apiKey: env.RIME_API_KEY,
          speaker: env.RIME_SPEAKER,
          model: env.RIME_MODEL,
        }
      : undefined,
    ttsProvider: env.TTS_PROVIDER,
    anthropic: {
      apiKey: env.ANTHROPIC_API_KEY,
    },
    groq: {
      apiKey: env.GROQ_API_KEY,
    },
    twilio: {
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      phoneNumber: env.TWILIO_PHONE_NUMBER,
      sipDomain: env.TWILIO_SIP_DOMAIN,
    },
    redis: {
      url: env.REDIS_URL,
    },
    mongodb: {
      url: env.MONGODB_URL,
    },
    s3: {
      endpoint: env.S3_ENDPOINT,
      accessKey: env.S3_ACCESS_KEY,
      secretKey: env.S3_SECRET_KEY,
      bucket: env.S3_BUCKET,
      region: env.S3_REGION,
    },
    backend: {
      url: env.BACKEND_URL,
      apiKey: env.BACKEND_API_KEY,
    },
    observability: {
      logLevel: env.LOG_LEVEL,
      metricsPort: env.METRICS_PORT,
    },
    alerting: {
      slackWebhookUrl: env.SLACK_WEBHOOK_URL,
      discordWebhookUrl: env.DISCORD_WEBHOOK_URL,
      latencyThresholdMs: env.ALERT_LATENCY_THRESHOLD_MS,
      alertOnCrash: env.ALERT_ON_CRASH === 'true',
      alertOnCallFailure: env.ALERT_ON_CALL_FAILURE === 'true',
    },
    pyannote: env.PYANNOTE_API_KEY
      ? {
          apiKey: env.PYANNOTE_API_KEY,
          mode: env.PYANNOTE_MODE,
          selfHostedUrl: env.PYANNOTE_SELF_HOSTED_URL,
        }
      : undefined,
  };

  cachedConfig = config;
  return config;
}

export function getConfig(): Config {
  if (!cachedConfig) {
    return loadConfig();
  }
  return cachedConfig;
}

export function clearConfigCache(): void {
  cachedConfig = null;
}
