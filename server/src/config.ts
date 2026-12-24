const env = process.env;
const production = env.NODE_ENV === 'production';
function required(name: string, devDefault: string) {
  if (env[name]) return env[name]!;
  if (production) throw new Error(`${name} must be set in production`);
  return devDefault;
}
export const config = {
  production,
  databaseUrl: required('DATABASE_URL', 'postgres://fwc:fwc@localhost:5432/fwc_dev'),
  appUrl: required('APP_URL', 'http://localhost:3000').replace(/\/$/, ''),
  port: Number(env.PORT ?? 3000),
  secret: required('APP_SECRET', 'development-only-secret'),
  vapid: { publicKey: env.VAPID_PUBLIC_KEY ?? '', privateKey: env.VAPID_PRIVATE_KEY ?? '', subject: env.VAPID_SUBJECT || 'mailto:admin@example.com' },
  smtpUrl: env.SMTP_URL ?? '',
  mailFrom: env.MAIL_FROM || 'Family Wealth Copilot <noreply@example.com>',
  anthropicKey: env.ANTHROPIC_API_KEY ?? '',
  anthropicModel: env.ANTHROPIC_MODEL || 'claude-opus-5-6',
  allowSignup: env.ALLOW_SIGNUP === 'true',
  marketData: env.MARKET_DATA || 'yahoo',
};
