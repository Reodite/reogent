import { publishRound } from "./store";
import type { PulseRoundInput } from "./validation";

export {
  MAX_PULSE_QUESTIONS,
  MAX_PULSE_QUESTION_LENGTH,
  MAX_PULSE_PUBLISH_BYTES,
  validatePulseRound,
  type PulseRoundInput,
  type PulseValidationResult,
} from "./validation";

export async function publishPulseRound(input: PulseRoundInput) {
  return publishRound(input);
}
