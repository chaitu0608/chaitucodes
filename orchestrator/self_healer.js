/**
 * CHAITUCODES AI ORCHESTRATOR // AUTONOMOUS SELF-HEALING FEEDBACK LOOP
 * Captures compiler/test diagnostics and feeds reflection prompts back into the agent.
 */

class SelfHealer {
  constructor(maxRetries = 2) {
    this.maxRetries = maxRetries;
  }

  generateFixPrompt(originalGoal, diagnostics, attemptNumber) {
    const errorDetails = diagnostics.map((d, i) => `[Issue ${i + 1}] (${d.type}): ${d.message.slice(0, 500)}`).join('\n\n');

    return `
================================================================================
AUTONOMOUS SELF-HEALING REFLECTION (Attempt ${attemptNumber} of ${this.maxRetries})
================================================================================
Original Objective: "${originalGoal}"

The Quality Gate reported failures during verification:

${errorDetails}

================================================================================
INSTRUCTIONS TO FIX:
1. Examine the root cause of the compilation error, revert selector, or assertion failure.
2. Edit the corresponding contract or test files to resolve the failure.
3. Strict hackathon rules still apply:
   - Use custom errors (e.g. error MyError();)
   - Checks-Effects-Interactions & nonReentrant
   - Zero private keys in .env
4. Ensure 'forge build' and 'forge test -vvv' pass completely.
================================================================================
`;
  }
}

module.exports = { SelfHealer };
