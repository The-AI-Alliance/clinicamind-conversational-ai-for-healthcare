# Conversation Design Guide

## Overview

This document outlines the conversation flow design for the ClinicaMind voice agent, including phase transitions, intent handling, and error recovery strategies.

## Conversation Phases

```mermaid
stateDiagram-v2
    [*] --> GREETING

    GREETING --> IDENTIFICATION: Verification needed
    GREETING --> INTENT_DISCOVERY: Identity known
    GREETING --> ERROR_RECOVERY: Repeated misunderstanding

    IDENTIFICATION --> INTENT_DISCOVERY: Verified
    IDENTIFICATION --> GREETING: Failed, retry
    IDENTIFICATION --> ERROR_RECOVERY: Max attempts

    INTENT_DISCOVERY --> ACTION_EXECUTION: Clear intent
    INTENT_DISCOVERY --> IDENTIFICATION: Verification needed
    INTENT_DISCOVERY --> ERROR_RECOVERY: Unclear after 2 attempts

    ACTION_EXECUTION --> CONFIRMATION: Success
    ACTION_EXECUTION --> INTENT_DISCOVERY: Different action
    ACTION_EXECUTION --> ERROR_RECOVERY: Tool failure

    CONFIRMATION --> FAREWELL: No more needs
    CONFIRMATION --> ACTION_EXECUTION: Additional action
    CONFIRMATION --> INTENT_DISCOVERY: New request

    ERROR_RECOVERY --> GREETING: Reset
    ERROR_RECOVERY --> IDENTIFICATION: Retry verification
    ERROR_RECOVERY --> FAREWELL: Transfer to human

    FAREWELL --> [*]
```

### Phase Descriptions

#### 1. GREETING
**Purpose:** Welcome the caller and set expectations.

**Inbound Example:**
> "Hello! Thank you for calling. This is Alex, your healthcare scheduling assistant. How may I help you today?"

**Outbound Example:**
> "Hello, this is Alex calling from the clinic regarding your upcoming appointment. Is this John?"

**Transitions:**
- → IDENTIFICATION (if action requires verification)
- → INTENT_DISCOVERY (if identity known or not required)
- → ERROR_RECOVERY (on repeated misunderstanding)

#### 2. IDENTIFICATION
**Purpose:** Verify patient identity before sensitive actions.

**Example:**
> "For your security, I'll need to verify your identity. Could you please provide your date of birth?"

**Verification Methods:**
1. Date of birth (primary)
2. Last 4 of phone number
3. Address on file

**Transitions:**
- → INTENT_DISCOVERY (on successful verification)
- → GREETING (on failed verification, retry)
- → ERROR_RECOVERY (on max verification attempts)

#### 3. INTENT_DISCOVERY
**Purpose:** Understand what the caller wants to accomplish.

**Supported Intents:**
- `confirm_appointment` - Confirm an upcoming appointment
- `reschedule_appointment` - Change appointment date/time
- `cancel_appointment` - Cancel an appointment
- `check_appointment` - Check appointment details
- `general_inquiry` - General questions

**Example:**
> User: "I need to reschedule my appointment"
> Agent: "I'd be happy to help you reschedule. You have an appointment with Dr. Smith on Tuesday at 2pm. What date would work better for you?"

**Transitions:**
- → ACTION_EXECUTION (on clear intent)
- → IDENTIFICATION (if verification needed)
- → ERROR_RECOVERY (on unclear intent after 2 attempts)

#### 4. ACTION_EXECUTION
**Purpose:** Execute the requested action via EHR tools.

**Tool Calls:**
```typescript
// Confirm appointment
confirm_appointment({ appointmentId, patientId })

// Reschedule appointment
reschedule_appointment({ appointmentId, patientId, newDateTime, reason })

// Cancel appointment
cancel_appointment({ appointmentId, patientId, reason })

// Lookup patient (for verification)
lookup_patient({ phoneNumber, dateOfBirth, lastName })
```

**Example:**
> Agent: "I'm updating your appointment now... Your appointment has been rescheduled to Thursday, January 18th at 10am with Dr. Smith."

**Transitions:**
- → CONFIRMATION (on success)
- → INTENT_DISCOVERY (if user wants different action)
- → ERROR_RECOVERY (on tool failure)

#### 5. CONFIRMATION
**Purpose:** Confirm the action was completed and check for additional needs.

**Example:**
> "Is there anything else I can help you with today?"

**Transitions:**
- → FAREWELL (if no more needs)
- → ACTION_EXECUTION (if additional action)
- → INTENT_DISCOVERY (if new request)

#### 6. FAREWELL
**Purpose:** End the conversation politely.

**Example:**
> "Thank you for calling. Have a great day!"

**Transitions:**
- None (terminal state)

#### 7. ERROR_RECOVERY
**Purpose:** Handle errors and get conversation back on track.

**Triggers:**
- Max verification attempts exceeded
- Repeated misunderstanding
- Tool execution failure
- Unclear intent after 2 attempts

**Example:**
> "I apologize, I'm having trouble understanding. Could you please repeat that or rephrase your request?"

**Escalation:**
After 3 errors, offer to transfer to human:
> "I'm sorry I'm having difficulty helping you. Would you like me to transfer you to a staff member?"

**Transitions:**
- → GREETING (on reset)
- → IDENTIFICATION (if retry verification)
- → FAREWELL (on transfer to human)

## Turn Management

### Turn States

```mermaid
stateDiagram-v2
    IDLE --> LISTENING: VAD detects speech
    LISTENING --> PROCESSING: End of speech
    LISTENING --> INTERRUPTED: Barge-in detected
    PROCESSING --> SPEAKING: Response ready
    SPEAKING --> IDLE: Finished speaking
    SPEAKING --> INTERRUPTED: User interrupts
    INTERRUPTED --> LISTENING: Process new input
```

- **IDLE:** Waiting for next action
- **LISTENING:** VAD detected speech, collecting audio
- **PROCESSING:** STT/LLM processing user input
- **SPEAKING:** Agent is speaking
- **INTERRUPTED:** User interrupted agent

### Interruption Handling

**Configuration:**
```typescript
{
  minSpeechDurationMs: 300,    // Min speech to trigger interrupt
  interruptionThresholdMs: 200, // Min agent speech before allowing
  cooldownMs: 500,              // Cooldown between interrupts
  allowBargeIn: true            // Enable barge-in
}
```

**Behavior:**
1. User starts speaking while agent is speaking
2. If speech > 300ms, trigger interruption
3. Agent stops speaking, enters LISTENING state
4. Agent acknowledges and processes new input

**Example:**
> Agent: "Your appointment is scheduled for Tuesday at—"
> User: "Actually, can I do Wednesday instead?"
> Agent: "Of course, let me check Wednesday availability..."

## Guardrails

### Forbidden Topics

The agent MUST NOT discuss:
- Medical advice
- Diagnosis
- Prescriptions
- Treatment recommendations
- Test results

**Response:**
> "I'm not able to provide medical advice. For questions about your health, please speak with your healthcare provider during your appointment."

### Required Verification

These actions require patient verification:
- Confirm appointment
- Reschedule appointment
- Cancel appointment

### Response Length

- Maximum response: 150 tokens
- Target: 1-2 sentences for conversational flow
- Exception: When listing multiple options

## Sample Conversations

### Inbound - Confirm Appointment

```
[GREETING]
Agent: Hello! Thank you for calling. This is Alex, your healthcare
       scheduling assistant. How may I help you today?

[INTENT_DISCOVERY]
User:  Hi, I'm calling to confirm my appointment.

[IDENTIFICATION]
Agent: I'd be happy to help with that. For your security, could you
       please provide your date of birth?
User:  January 15th, 1985.
Agent: Thank you. I've verified your identity.

[ACTION_EXECUTION]
Agent: I can see you have an appointment with Dr. Smith on Tuesday,
       January 16th at 2pm. Would you like to confirm this appointment?
User:  Yes, please.
Agent: Perfect, your appointment is now confirmed.

[CONFIRMATION]
Agent: Is there anything else I can help you with today?
User:  No, that's all.

[FAREWELL]
Agent: Thank you for calling. We'll see you on Tuesday!
```

### Outbound - Appointment Reminder

```
[GREETING]
Agent: Hello, this is Alex calling from ClinicaMind regarding your
       upcoming appointment. Is this John Smith?
User:  Yes, speaking.

[ACTION_EXECUTION]
Agent: Great! I'm calling to remind you about your appointment with
       Dr. Johnson tomorrow at 10am. Can you confirm you'll be attending?
User:  Oh, actually I need to reschedule. Something came up.

[INTENT_DISCOVERY → ACTION_EXECUTION]
Agent: No problem. I'd be happy to help reschedule. What day would
       work better for you?
User:  How about Friday?
Agent: I have availability at 9am, 11am, or 2pm on Friday. Which works best?
User:  11am please.
Agent: I've rescheduled your appointment to Friday at 11am with Dr. Johnson.

[CONFIRMATION]
Agent: Is there anything else I can help you with?
User:  Nope, thanks!

[FAREWELL]
Agent: You're welcome! We'll see you Friday. Have a great day!
```

### Error Recovery

```
[GREETING]
Agent: Hello! Thank you for calling. This is Alex. How may I help you?

[INTENT_DISCOVERY - Unclear]
User:  Yeah, so I got this letter about something...

[ERROR_RECOVERY]
Agent: I'd be happy to help. Could you tell me more about what
       the letter was regarding?
User:  It's about my appointment or something, I think.
Agent: Are you calling to confirm, reschedule, or check on an appointment?
User:  Um, check on it I guess.

[IDENTIFICATION]
Agent: I can look that up for you. Could you please verify your
       date of birth?
...
```
