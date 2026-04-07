import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadConfig, clearConfigCache, type Config } from '../../src/config/config.js';

describe('Config', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    clearConfigCache();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
    clearConfigCache();
  });

  const setRequiredEnv = () => {
    process.env['LIVEKIT_URL'] = 'ws://localhost:7880';
    process.env['LIVEKIT_API_KEY'] = 'devkey';
    process.env['LIVEKIT_API_SECRET'] = 'devsecret';
    process.env['DEEPGRAM_API_KEY'] = 'test-deepgram-key';
    process.env['CARTESIA_API_KEY'] = 'test-cartesia-key';
    process.env['GROQ_API_KEY'] = 'test-groq-key';
    // Optional: Anthropic is only needed for Mastra/Claude
    process.env['ANTHROPIC_API_KEY'] = 'test-anthropic-key';
    // Optional: Twilio only needed for main server
    process.env['TWILIO_ACCOUNT_SID'] = 'ACtest';
    process.env['TWILIO_AUTH_TOKEN'] = 'test-auth-token';
    process.env['TWILIO_PHONE_NUMBER'] = '+15551234567';
    // Optional: S3 only needed for recording storage
    process.env['S3_ACCESS_KEY'] = 'minioadmin';
    process.env['S3_SECRET_KEY'] = 'minioadmin';
  };

  it('should load config with all required environment variables', () => {
    setRequiredEnv();

    const config = loadConfig();

    expect(config.livekit.url).toBe('ws://localhost:7880');
    expect(config.livekit.apiKey).toBe('devkey');
    expect(config.livekit.apiSecret).toBe('devsecret');
    expect(config.deepgram.apiKey).toBe('test-deepgram-key');
    expect(config.cartesia.apiKey).toBe('test-cartesia-key');
    expect(config.groq.apiKey).toBe('test-groq-key');
    expect(config.anthropic.apiKey).toBe('test-anthropic-key');
  });

  it('should throw error when required environment variables are missing', () => {
    expect(() => loadConfig()).toThrow('Configuration validation failed');
  });

  it('should use default values for optional config', () => {
    setRequiredEnv();
    process.env['NODE_ENV'] = 'development';

    const config = loadConfig();

    expect(config.env).toBe('development');
    expect(config.redis.url).toBe('redis://localhost:6379');
    expect(config.s3.bucket).toBe('recordings');
    expect(config.observability.logLevel).toBe('info');
  });

  it('should cache config after first load', () => {
    setRequiredEnv();

    const config1 = loadConfig();
    const config2 = loadConfig();

    expect(config1).toBe(config2);
  });

  it('should clear cache when requested', () => {
    setRequiredEnv();

    const config1 = loadConfig();
    clearConfigCache();
    const config2 = loadConfig();

    expect(config1).not.toBe(config2);
    expect(config1).toEqual(config2);
  });

  it('should parse optional nvidia riva config', () => {
    setRequiredEnv();
    process.env['NVIDIA_RIVA_URL'] = 'https://riva.example.com';
    process.env['NVIDIA_RIVA_API_KEY'] = 'riva-key';

    const config = loadConfig();

    expect(config.nvidiaRiva).toBeDefined();
    expect(config.nvidiaRiva?.url).toBe('https://riva.example.com');
    expect(config.nvidiaRiva?.apiKey).toBe('riva-key');
  });

  it('should not include nvidia riva when url not provided', () => {
    setRequiredEnv();

    const config = loadConfig();

    expect(config.nvidiaRiva).toBeUndefined();
  });
});
