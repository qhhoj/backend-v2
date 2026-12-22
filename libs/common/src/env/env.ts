import type { ConfigPart } from './config-parts';
import { EnvReader } from './env-reader';
import type { EnvSource } from './env-reader';

/** The loaded config of the running process (`EnvModule.forRoot`); a consumer types it as the parts it reads. */
export const ENV = Symbol('ENV');

/**
 * Fixed values of the process, such as limits and costs, set in
 * `EnvModule.forRoot` and never read from the environment. Tests replace them.
 */
export const TUNING = Symbol('TUNING');

type IntersectionOf<Union> = (
  Union extends unknown ? (value: Union) => void : never
) extends (value: infer Intersection) => void
  ? Intersection
  : never;

type PartConfig<Part> = Part extends ConfigPart<infer Config> ? Config : never;

/** What a process declares: its parts, and the loader that reads them. */
export interface ProcessConfig<Config> {
  load(source?: EnvSource): Config;
}

export type ConfigOf<Process> =
  Process extends ProcessConfig<infer Config> ? Config : never;

/**
 * `load` reads only the variables that the parts name, so all three processes
 * can share one env file. It reports every problem at once.
 */
export function processConfig<Parts extends ConfigPart<object>[]>(
  ...parts: Parts
): ProcessConfig<IntersectionOf<PartConfig<Parts[number]>>> {
  return {
    load(source = process.env) {
      const reader = new EnvReader(source);
      const config = parts.reduce<object>(
        (read, part) => ({ ...read, ...part.read(reader) }),
        {},
      );
      const problems = [
        ...reader.problems,
        ...parts.flatMap((part) => part.check?.(config) ?? []),
      ];
      if (problems.length)
        throw new Error(`Invalid environment: ${problems.join('; ')}`);
      return config as IntersectionOf<PartConfig<Parts[number]>>;
    },
  };
}
