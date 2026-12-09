import { describe, expect, it } from 'vitest';
import { executiveReadoutNeedsRepair, replaceExecutiveReadout } from '../brief-readout.js';

describe('Executive readout layout', () => {
  const prose = '# Brief\n\n## Executive readout\n\nSearch clicks fell [S07]. Traffic converted poorly [S03].\n\n## Historical movement\n\nOlder data.\n';

  it('detects prose and accepts a concise bullet readout', () => {
    expect(executiveReadoutNeedsRepair(prose)).toBe(true);
    const revised = replaceExecutiveReadout(prose, '- Search clicks fell [S07].\n- Traffic converted poorly [S03].\n- Tests remain open [S17].\n- Some sources are degraded [S00].');
    expect(executiveReadoutNeedsRepair(revised)).toBe(false);
    expect(revised).toContain('## Historical movement\n\nOlder data.');
    expect(revised).not.toContain('Search clicks fell [S07]. Traffic');
  });

  it('rejects a short or non-bulleted repair', () => {
    expect(() => replaceExecutiveReadout(prose, '- One [S01].\n- Two [S02].')).toThrow('4–6 bullets');
  });
});
