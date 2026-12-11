import { describe, expect, it } from 'vitest';
import { sanitizeAiCommand } from './aiCommandParser';

describe('sanitizeAiCommand', () => {
  const bounds = { minY: 0, maxY: 30 };

  it('validates and clamps valid LLM command fields', () => {
    const cmd = sanitizeAiCommand(
      {
        colorMode: 'Potentiel Solaire',
        sunHour: 25,
        sunMonth: 12,
        minHeight: 15,
        maxHeight: 28,
        visibleClasses: {
          buildings: true,
          ground: false,
          highVeg: false,
        },
        searchAddress: '  10 rue de Rivoli Paris  ',
      },
      bounds
    );

    expect(cmd.colorMode).toBe('Potentiel Solaire');
    expect(cmd.sunHour).toBe(21);
    expect(cmd.sunMonth).toBe(12);
    expect(cmd.minHeight).toBe(15);
    expect(cmd.maxHeight).toBe(28);
    expect(cmd.visibleClasses).toEqual({
      buildings: true,
      ground: false,
      highVeg: false,
    });
    expect(cmd.searchAddress).toBe('10 rue de Rivoli Paris');
  });

  it('ignores invalid types, unknown color modes, and non-boolean class flags', () => {
    const cmd = sanitizeAiCommand(
      {
        colorMode: 'Inconnu',
        sunHour: 'midi',
        sunMonth: 0,
        minHeight: -10,
        visibleClasses: { buildings: 'oui', water: true },
        searchAddress: '   ',
      },
      bounds
    );

    expect(cmd.colorMode).toBeUndefined();
    expect(cmd.sunHour).toBeUndefined();
    expect(cmd.sunMonth).toBe(1);
    expect(cmd.minHeight).toBe(0);
    expect(cmd.visibleClasses).toEqual({ water: true });
    expect(cmd.searchAddress).toBeUndefined();
  });

  it('returns empty command for non-object payloads', () => {
    expect(sanitizeAiCommand(null, bounds)).toEqual({});
    expect(sanitizeAiCommand('invalid', bounds)).toEqual({});
  });
});
