/**
 * Last line of defence for the game server process.
 *
 * Socket handlers are already wrapped in try/catch (socket/handlers.ts), but
 * room timers, bot timers and promise chains run outside those wrappers. A
 * single throw there would be an uncaught exception that kills the process
 * and drops every room at once. Log it and keep the other rooms alive.
 */
type Logger = Pick<Console, 'error'>;

export function installProcessGuards(
  proc: Pick<NodeJS.Process, 'on'> = process,
  logger: Logger = console,
): void {
  proc.on('uncaughtException', (err) => {
    logger.error('[uncaughtException]', err);
  });
  proc.on('unhandledRejection', (reason) => {
    logger.error('[unhandledRejection]', reason);
  });
}
