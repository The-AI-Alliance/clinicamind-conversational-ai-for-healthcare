/**
 * PM2 Ecosystem Configuration
 *
 * Manages both the voice agent and dashboard server processes.
 *
 * Usage:
 *   pm2 start ecosystem.config.cjs              # Start all apps
 *   pm2 start ecosystem.config.cjs --only voice-agent
 *   pm2 stop ecosystem.config.cjs
 *   pm2 restart ecosystem.config.cjs
 *   pm2 logs voice-agent
 *   pm2 monit                                   # Real-time monitoring
 */

module.exports = {
  apps: [
    {
      name: 'voice-agent',
      script: 'pnpm',
      args: 'agent:supervised',
      cwd: __dirname,
      interpreter: 'none',

      // Restart policy
      max_restarts: 10,
      min_uptime: '30s',
      max_memory_restart: '1G',
      restart_delay: 5000,

      // Environment
      env: {
        NODE_ENV: 'production',
        INFRA_SOURCE: 'ec2',
      },

      // Logging
      error_file: 'logs/agent-error.log',
      out_file: 'logs/agent-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,

      // Log rotation (requires pm2-logrotate module)
      // pm2 install pm2-logrotate
      // pm2 set pm2-logrotate:max_size 50M
      // pm2 set pm2-logrotate:retain 7

      // Graceful shutdown
      kill_timeout: 10000,
      wait_ready: true,
      listen_timeout: 30000,
    },
    {
      name: 'dashboard-server',
      script: 'pnpm',
      args: 'start',
      cwd: '../voice-dashboard/server',
      interpreter: 'none',

      // Restart policy
      max_restarts: 10,
      min_uptime: '10s',
      max_memory_restart: '512M',
      restart_delay: 3000,

      // Environment
      env: {
        NODE_ENV: 'production',
        PORT: 4000,
      },

      // Logging
      error_file: 'logs/dashboard-error.log',
      out_file: 'logs/dashboard-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,

      // Graceful shutdown
      kill_timeout: 5000,
    },
  ],
};
