# Luna Voice Agent Prompts

This directory contains the system prompts for Luna, the voice assistant for Bon Leven.

## Overview

Luna is configured with a detailed persona and conversation flow based on the original ElevenLabs configuration. The prompt uses template variables that are dynamically replaced with actual appointment data.

## Files

- **luna-prompt.ts** - Main system prompt with full conversation flow, persona, and safety guardrails

## How It Works

### 1. Template Variables

The Luna prompt uses `{{variable}}` syntax for dynamic content:

```
"I'm calling to confirm the appointment for {{visit_reason}} on {{appointment_date}}
at {{appointment_time}} with Dr. {{provider_first_name}} {{provider_last_name}}."
```

### 2. Variable Substitution

Variables are defined in `src/config/appointment-defaults.ts`:

```typescript
export interface AppointmentVariables {
  first_name: string;
  last_name: string;
  provider_first_name: string;
  provider_last_name: string;
  provider_specialty: string;
  appointment_date: string;
  appointment_time: string;
  visit_reason: string;
  // ... etc
}
```

### 3. Default Test Values

For development and testing, default values are provided:

```typescript
export const DEFAULT_APPOINTMENT_VARIABLES: AppointmentVariables = {
  first_name: 'John',
  last_name: 'Smith',
  provider_first_name: 'Julio',
  provider_last_name: 'Vega',
  provider_specialty: 'Neurology',
  appointment_date: 'January 6',
  appointment_time: '11:30 AM',
  visit_reason: 'Follow Up',
  // ...
};
```

### 4. Production Usage

In production, appointment variables will be fetched from the database:

```typescript
// workers/livekit-agent.ts
entry: async (ctx: JobContext) => {
  const callId = extractCallId(ctx.room.name);

  // Fetch from database
  const appointmentVars = await fetchAppointmentDetails(callId);

  // Create personalized agent
  const assistant = new HealthcareAssistant(callId, roomName, appointmentVars);
  // ...
}
```

## Customizing the Prompt

### Updating Luna's Behavior

Edit `luna-prompt.ts` to modify:
- Conversation flow phases
- Response templates
- Safety guardrails
- Business information

### Adding New Variables

1. Add to `AppointmentVariables` interface in `appointment-defaults.ts`
2. Add default value to `DEFAULT_APPOINTMENT_VARIABLES`
3. Use `{{new_variable}}` in `luna-prompt.ts`
4. Variables are automatically substituted via `substituteVariables()`

### Testing Changes

```bash
# Update default variables
vim src/config/appointment-defaults.ts

# Restart agent to pick up changes
pkill -f livekit-agent
pnpm agent:livekit:dev

# Call the test number to verify
```

## Prompt Structure

The Luna prompt follows this structure:

1. **Persona** - Identity, tone, pacing, speaking style
2. **Critical Rules** - Core behavioral directives
3. **Safety Guardrails** - What NOT to do, privacy rules
4. **Business Info** - Practice details, hours, contact
5. **Conversation Flow** - Phase-by-phase script with branching logic
   - Phase 1: Verification
   - Phase 2: Appointment Context
   - Phase 3: Handle Response (confirm/reschedule/cancel)
   - Phase 4: Instructions (for confirmed appointments)
6. **Special Situations** - Edge cases (connection issues, holds, noise)
7. **Language Support** - Spanish translations

## Key Features

### Adaptive Pacing
Luna matches the caller's speaking pace - slowing down for uncertain speakers, speeding up slightly for fast talkers.

### Interruption Handling
If background noise interrupts mid-sentence, Luna stops immediately and resumes with "No problem. As I was saying..."

### Privacy-First
Appointment details are NOT revealed until identity is verified. Generic responses for unverified callers.

### Caretaker Support
Handles spouse/parent/child callers with authorization verification flow.

### Natural Language
Uses contractions, keeps responses to 1-2 sentences, avoids robotic phrasing.

## Example Conversation

```
Luna: [waits for user]
User: "Hello?"
Luna: "Hi, I'm Luna, the digital assistant for Bon Leven. May I speak with John?"
User: "This is he."
Luna: "I'm calling to confirm the appointment for Follow Up on January 6 at 11:30 AM
       with Dr. Julio Vega. Does that still work?"
User: "Actually, I need to reschedule."
Luna: "No problem. I'll let the front desk know, and they will reach out to you
       directly to find a new time."
```

## Migration from ElevenLabs

This prompt is a direct translation of the ElevenLabs JSON configuration, adapted for LiveKit Agents framework. All conversation logic, safety guardrails, and persona details have been preserved.
