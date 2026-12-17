// Per-agent entropy policy. An agent file may carry an explicit block:
//   "entropy": { "provider": "nist-beacon", "allowClassical": true, "approval": "who approved it, when, in what words" }
// It is never a silent fallback: allowClassical must be literally true AND approval must be a non-empty statement,
// otherwise a quantumNative agent still refuses a quantum=false source. A command-line --provider overrides the provider only.
export function entropyPolicyFor(agent, flags = {}) {
  const p = agent.entropy;
  if (p === undefined) return { providerId: flags.provider, allowClassical: !!flags.allowClassicalEntropy, fromConfig: false };
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('agent.entropy must be an object');
  const known = ['provider', 'allowClassical', 'approval'];
  for (const k of Object.keys(p)) if (!known.includes(k)) throw new Error('agent.entropy.' + k + ' is not a known field (known: ' + known.join(', ') + ')');
  if (p.provider !== undefined && !['ibm', 'nist-beacon'].includes(p.provider)) throw new Error('agent.entropy.provider must be "ibm" or "nist-beacon"');
  const approved = p.allowClassical === true && typeof p.approval === 'string' && p.approval.trim() !== '';
  if (p.allowClassical === true && !approved) throw new Error('agent.entropy.allowClassical is true but agent.entropy.approval is missing: record who approved the classical entropy and when');
  return { providerId: flags.provider ?? p.provider, allowClassical: approved || !!flags.allowClassicalEntropy, fromConfig: approved, approval: approved ? p.approval : undefined };
}
