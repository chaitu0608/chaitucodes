'use strict';

const GATEWAY_ENV_NAMES = new Set([
  'OPENROUTER_API_KEY', 'KILO_API_KEY', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
  'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'HF_TOKEN', 'HUGGINGFACEHUB_API_TOKEN',
  'MISTRAL_API_KEY', 'NVIDIA_API_KEY', 'NVIDIA_NIM_API_KEY'
]);

function withoutGatewayCredentials(env = process.env) {
  const clean = { ...env };
  for (const name of GATEWAY_ENV_NAMES) delete clean[name];
  return clean;
}

module.exports = { GATEWAY_ENV_NAMES, withoutGatewayCredentials };
