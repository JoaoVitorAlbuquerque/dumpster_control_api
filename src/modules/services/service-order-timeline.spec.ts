import { buildOrderTiming, TimelineStateInfo } from './service-order-timeline';

/**
 * Pure unit tests — no database. Every edge case here is about event ordering and nulls,
 * which is exactly what should not need Postgres to verify.
 */
describe('buildOrderTiming', () => {
  const states = new Map<string, TimelineStateInfo>([
    ['s1', { name: 'Início', category: 'OPEN' }],
    ['s2', { name: 'Trabalhando', category: 'IN_PROGRESS' }],
    ['s3', { name: 'Finalizado', category: 'DONE' }],
    ['s4', { name: 'Cancelado', category: 'CANCELLED' }],
  ]);

  const at = (hoursFromStart: number) =>
    new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + hoursFromStart * 3_600_000);

  const enter = (stateId: string, hours: number, type = 'TRANSITION') => ({
    type,
    toStateId: stateId,
    createdAt: at(hours),
  });

  it('measures each step and closes the total on the final state', () => {
    const timing = buildOrderTiming({
      events: [enter('s1', 0, 'CREATED'), enter('s2', 2), enter('s3', 10)],
      states,
      now: at(100),
    });

    expect(timing.steps.map((s) => [s.stateName, s.elapsedHours])).toEqual([
      ['Início', 2],
      ['Trabalhando', 8],
      // The order rests in "Finalizado" forever; 0 would read as "instantaneous".
      ['Finalizado', null],
    ]);
    expect(timing.isFinished).toBe(true);
    // Ends when it reached the final state, not "now" — 90h later.
    expect(timing.totalHours).toBe(10);
  });

  it('keeps the current step running against now', () => {
    const timing = buildOrderTiming({
      events: [enter('s1', 0, 'CREATED'), enter('s2', 2)],
      states,
      now: at(9.5),
    });

    expect(timing.steps[1]).toMatchObject({
      elapsedHours: 7.5,
      isCurrent: true,
      leftAt: null,
    });
    expect(timing.isFinished).toBe(false);
    expect(timing.totalHours).toBe(9.5);
  });

  it('treats a cancellation as final too', () => {
    const timing = buildOrderTiming({
      events: [enter('s1', 0, 'CREATED'), enter('s4', 5)],
      states,
      now: at(80),
    });

    expect(timing.steps[1].elapsedHours).toBeNull();
    expect(timing.isFinished).toBe(true);
    expect(timing.totalHours).toBe(5);
  });

  it('ignores events that do not change state', () => {
    const timing = buildOrderTiming({
      events: [
        enter('s1', 0, 'CREATED'),
        // These carry no target state and would cut the step in half if counted.
        { type: 'COMMENT', toStateId: null, createdAt: at(1) },
        { type: 'ASSIGNED', toStateId: null, createdAt: at(1.5) },
        { type: 'DIVERGENCE_OPENED', toStateId: null, createdAt: at(2) },
        enter('s2', 4),
      ],
      states,
      now: at(4),
    });

    expect(timing.steps).toHaveLength(2);
    expect(timing.steps[0].elapsedHours).toBe(4);
  });

  it('reports blocked hours without discounting them from the step', () => {
    const timing = buildOrderTiming({
      events: [enter('s1', 0, 'CREATED'), enter('s2', 2), enter('s3', 12)],
      divergences: [{ stateId: 's2', createdAt: at(3), resolvedAt: at(9) }],
      states,
      now: at(20),
    });

    // The step still shows the full wall-clock time; the block is reported beside it.
    expect(timing.steps[1]).toMatchObject({
      elapsedHours: 10,
      blockedHours: 6,
    });
    expect(timing.steps[0].blockedHours).toBe(0);
    expect(timing.totalBlockedHours).toBe(6);
  });

  it('counts an unresolved divergence up to now', () => {
    const timing = buildOrderTiming({
      events: [enter('s1', 0, 'CREATED'), enter('s2', 1)],
      divergences: [{ stateId: 's2', createdAt: at(3), resolvedAt: null }],
      states,
      now: at(8),
    });

    expect(timing.steps[1].blockedHours).toBe(5);
  });

  it('clamps a divergence to the step it belongs to', () => {
    const timing = buildOrderTiming({
      events: [enter('s1', 0, 'CREATED'), enter('s2', 4), enter('s3', 6)],
      // Resolved long after the order had already left "Início".
      divergences: [{ stateId: 's1', createdAt: at(2), resolvedAt: at(50) }],
      states,
      now: at(60),
    });

    // Only the 2h that overlapped the step count, not the 48h of the divergence.
    expect(timing.steps[0].blockedHours).toBe(2);
    expect(timing.totalBlockedHours).toBe(2);
  });

  it('survives an order with no events', () => {
    const timing = buildOrderTiming({ events: [], states, now: at(1) });

    expect(timing).toEqual({
      steps: [],
      totalHours: null,
      totalBlockedHours: 0,
      isFinished: false,
    });
  });

  it('does not break when a state was deleted from the workflow', () => {
    const timing = buildOrderTiming({
      events: [enter('gone', 0, 'CREATED'), enter('s2', 3)],
      states,
      now: at(5),
    });

    expect(timing.steps[0]).toMatchObject({
      stateName: null,
      category: null,
      elapsedHours: 3,
    });
  });
});
