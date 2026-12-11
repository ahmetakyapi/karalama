import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import { installProcessGuards } from './processGuard';

describe('installProcessGuards', () => {
  it('logs uncaught exceptions and rejections instead of letting them crash', () => {
    const proc = new EventEmitter();
    const logger = { error: vi.fn() };
    installProcessGuards(proc as unknown as NodeJS.Process, logger);

    const err = new Error('timer boom');
    proc.emit('uncaughtException', err);
    proc.emit('unhandledRejection', 'bad promise');

    expect(logger.error).toHaveBeenCalledWith('[uncaughtException]', err);
    expect(logger.error).toHaveBeenCalledWith('[unhandledRejection]', 'bad promise');
  });
});
