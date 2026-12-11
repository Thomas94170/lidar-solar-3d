import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const vertSource = readFileSync(resolve(process.cwd(), 'src/shaders/point.vert.glsl'), 'utf-8');
const fragSource = readFileSync(resolve(process.cwd(), 'src/shaders/point.frag.glsl'), 'utf-8');

describe('Contrat Shaders GLSL <-> TypeScript', () => {
  it('déclare tous les uniforms pilotés par main.ts et ui.ts', () => {
    const vertUniforms = [
      'uPointSize',
      'uPixelRatio',
      'uMinY',
      'uMaxY',
      'uMaxHeightFilter',
      'uClassVisibility',
    ];
    for (const uniform of vertUniforms) {
      expect(vertSource).toContain(uniform);
    }

    expect(fragSource).toContain('uColorMode');
  });

  it('déclare l attribut aClassification utilisé par lidarLoader.ts', () => {
    expect(vertSource).toContain('attribute float aClassification;');
  });

  it('contient une fonction main() dans les deux shaders', () => {
    expect(vertSource).toMatch(/void\s+main\s*\(\s*\)/);
    expect(fragSource).toMatch(/void\s+main\s*\(\s*\)/);
  });
});
