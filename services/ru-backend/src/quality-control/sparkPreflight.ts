import { qcConfig, usesSpark, validateQcConfig } from './config';
import { SparkTransport } from './sparkProvider';

async function main() {
  validateQcConfig();
  if (!qcConfig.enabled || !qcConfig.workerEnabled || !usesSpark()) {
    throw new Error('Local inference is not enabled');
  }
  const transport = new SparkTransport({
    baseUrl: qcConfig.sparkApiUrl,
    apiKey: qcConfig.sparkApiKey,
    proxyUrl: qcConfig.sparkHttpProxy,
  });
  const ready = await transport.json('ready', 12_000) as { stt?: unknown; llm?: unknown; model?: unknown };
  if (ready?.stt !== 'ready' || ready?.llm !== 'ready' || ready?.model !== qcConfig.sparkLlmModel) {
    throw new Error('Unexpected Spark readiness response');
  }
  console.log('Spark QC readiness verified');
}

void main().then(() => process.exit(0), () => {
  console.error('Spark QC readiness failed. Check the Tailscale route, gateway key and model services.');
  process.exit(1);
});
