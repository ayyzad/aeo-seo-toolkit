import { spawnSync } from 'node:child_process';
import { ROOT, which } from './lib.js';

export type AgentName = 'claude' | 'codex';

export function detectAgent(prefer?: string): AgentName | null {
  if (prefer === 'claude' || prefer === 'codex') return which(prefer) ? prefer : null;
  if (which('claude')) return 'claude';
  if (which('codex')) return 'codex';
  return null;
}

/**
 * Hand the setup brief to a coding agent running headless in this repo.
 * claude: `claude -p <prompt>`; codex: `codex exec <prompt>`. Output streams to the terminal.
 */
export function runAgent(agent: AgentName, prompt: string): number {
  const args = agent === 'claude'
    ? ['-p', prompt, '--permission-mode', 'acceptEdits', '--allowedTools', 'Read,Write,Edit,Glob,Grep,WebFetch,WebSearch,Bash(npm run validate-site:*),Bash(npx tsx:*)']
    : ['exec', '--full-auto', prompt];
  return spawnSync(agent, args, { stdio: 'inherit', cwd: ROOT }).status ?? 1;
}

export function setupPrompt(siteId: string): string {
  return [
    `You are setting up the site "${siteId}" in this AEO + SEO toolkit.`,
    `Read setup/AGENT-SETUP.md in full, then follow it exactly for site "${siteId}".`,
    `Read sites/example-site/ first: it is the reference for every file's shape.`,
    `Write only inside sites/${siteId}/. When you finish, run: npm run validate-site -- --site ${siteId}`,
    `and fix every error it reports before you stop. Finish with a short summary of what you wrote and what you were unsure about.`,
  ].join('\n');
}
