import { describe, expect, it } from 'vitest';
import * as core from '../src/index.js';

describe('scaffold', () => {
  it('loads @forge/core', () => {
    expect(core).toBeTypeOf('object');
  });
});
