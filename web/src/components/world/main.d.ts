/** Builds the robot's ledge on the canvas #world. Throws where there is no WebGL. */
export function startWorld(options: { onStep(step: number): void }): Promise<void>;
