module.exports = {
  apps: [
    {
      name: 'piece-recorder',
      script: './server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: ['server.js', 'src', 'views'],
      watch_delay: 1000,
      ignore_watch: [
        'node_modules',
        '.venv-cuda',
        'public',
        'recordings',
        'models',
        'config',
        '**/__pycache__',
        '**/*.pyc',
        '*.pyc',
        '**/*.css',
        '*.css',
        '.git',
      ],
      kill_timeout: 5000,
      env: {
        NODE_ENV: 'production',
        PORT: 3001,
      },
    },
  ],
};
