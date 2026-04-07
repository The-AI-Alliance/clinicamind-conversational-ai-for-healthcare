/**
 * End Call Tool
 *
 * Allows the agent to gracefully terminate the call after completing
 * the conversation flow.
 */

import { createChildLogger } from '../../observability/logger.js';

const logger = createChildLogger({ module: 'end-call-tool' });

export interface EndCallParams {
  reason: 'completed' | 'wrong_number' | 'patient_unavailable' | 'bad_connection';
  summary?: string;
}

export interface EndCallResult {
  success: boolean;
  message: string;
}

/**
 * End the current call
 *
 * This function is called by the LLM when the conversation is complete
 * and the call should be terminated.
 */
export async function endCall(params: EndCallParams): Promise<EndCallResult> {
  const { reason, summary } = params;

  logger.info(
    {
      reason,
      summary,
    },
    'Agent requesting call termination'
  );

  // Return success - the actual disconnection will be handled by
  // the agent session cleanup after this tool completes
  return {
    success: true,
    message: `Call will be terminated. Reason: ${reason}`,
  };
}

/**
 * Tool definition for LiveKit Agents framework
 */
export const endCallTool = {
  name: 'end_call',
  description: `End the current phone call after completing the conversation.

Use this tool when:
- You have said your final goodbye message
- The conversation has reached a natural conclusion
- The call should be terminated (wrong number, patient unavailable, bad connection)

CRITICAL: Call this IMMEDIATELY after saying your goodbye message. Do NOT wait for user response.

Examples of when to use:
- After saying "Thank you for your time, John. See you soon! Have a great day, goodbye!"
- After saying "Oh, I apologize for the mix-up. I'll update our records. Have a nice day."
- After saying "I understand. Could you please ask him to give us a call back. Thank you."
- After saying "You know, it sounds like we have a bad connection. I'll try calling you back in a few minutes. Bye!"`,
  parameters: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        enum: ['completed', 'wrong_number', 'patient_unavailable', 'bad_connection'],
        description: 'The reason for ending the call',
      },
      summary: {
        type: 'string',
        description: 'Optional brief summary of the call outcome (e.g., "appointment confirmed", "rescheduling requested", "wrong number")',
      },
    },
    required: ['reason'],
  },
  function: endCall,
};
