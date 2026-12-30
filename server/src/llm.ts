import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import { config } from './config.ts';

const client = config.anthropicKey ? new Anthropic({ apiKey: config.anthropicKey, timeout: 60_000 }) : null;
export const llmEnabled = () => !!client;

/**
 * Schema-constrained JSON from Claude, or null if no key is configured or the call fails.
 * (Current models reject `temperature`; the schema plus low effort is what keeps output constrained.)
 * Callers always have a non-AI path.
 */
export async function askJson<T extends z.ZodType>(schema: T, system: string, user: string): Promise<z.infer<T> | null> {
  if (!client) return null;
  try {
    const r = await client.messages.parse({
      model: config.anthropicModel, max_tokens: 16000, system,
      messages: [{ role: 'user', content: user }],
      output_config: { format: zodOutputFormat(schema), effort: 'low' },
    });
    if (r.stop_reason !== 'end_turn' || !r.parsed_output) throw new Error(`stopped: ${r.stop_reason}`);
    return r.parsed_output as z.infer<T>;
  } catch (e) {
    console.warn('Claude request failed, using built-in rules:', (e as Error).message.slice(0, 200));
    return null;
  }
}
/** For judgement rather than extraction: thinks harder and can take a few minutes. Null if there is no key or it fails, like askJson. */
export async function askDeep<T extends z.ZodType>(schema: T, system: string, user: string): Promise<z.infer<T> | null> {
  if (!client) return null;
  try {
    const r = await client.messages.stream({
      model: config.anthropicModel, max_tokens: 32000, system,
      messages: [{ role: 'user', content: user }],
      output_config: { format: zodOutputFormat(schema), effort: 'high' },
    }, { timeout: 300_000, maxRetries: 1 }).finalMessage();
    if (r.stop_reason !== 'end_turn' || !r.parsed_output) throw new Error(`stopped: ${r.stop_reason}`);
    return r.parsed_output as z.infer<T>;
  } catch (e) {
    console.warn('Claude request failed, using built-in rules:', (e as Error).message.slice(0, 200));
    return null;
  }
}
/** Mask card/account-length digit runs before text leaves the server. */
export const redact = (s: string) => s.replace(/\b\d(?:[ -]?\d){7,18}\b/g, '[number]');
