import { z } from 'zod';
import { createChildLogger } from '../../observability/logger.js';
import { ConversationStateMachine } from '../conversation-state.js';

const logger = createChildLogger({ module: 'tools' });

export interface ToolContext {
  stateMachine: ConversationStateMachine;
  backendUrl: string;
  backendApiKey: string | undefined;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: object;
  execute: (input: Record<string, unknown>) => Promise<unknown>;
}

async function callBackend<T>(
  context: ToolContext,
  endpoint: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body?: unknown
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (context.backendApiKey) {
    headers['Authorization'] = `Bearer ${context.backendApiKey}`;
  }

  const fetchOptions: RequestInit = {
    method,
    headers,
  };

  if (body !== undefined) {
    fetchOptions.body = JSON.stringify(body);
  }

  const response = await fetch(`${context.backendUrl}${endpoint}`, fetchOptions);

  if (!response.ok) {
    throw new Error(`Backend request failed: ${response.status} ${response.statusText}`);
  }

  return response.json() as Promise<T>;
}

// Lookup Patient Tool
const lookupPatientSchema = z.object({
  phoneNumber: z.string().optional(),
  dateOfBirth: z.string().optional(),
  lastName: z.string().optional(),
});

type LookupPatientInput = z.infer<typeof lookupPatientSchema>;

interface PatientInfo {
  id: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  phoneNumber: string;
  email?: string;
}

function createLookupPatientTool(context: ToolContext): ToolDefinition {
  return {
    name: 'lookup_patient',
    description: 'Look up a patient by phone number, date of birth, or last name. Use this to verify patient identity.',
    parameters: {
      type: 'object',
      properties: {
        phoneNumber: {
          type: 'string',
          description: 'Patient phone number',
        },
        dateOfBirth: {
          type: 'string',
          description: 'Patient date of birth in YYYY-MM-DD format',
        },
        lastName: {
          type: 'string',
          description: 'Patient last name',
        },
      },
    },
    execute: async (rawInput: Record<string, unknown>) => {
      const input = rawInput as LookupPatientInput;
      logger.info({ input }, 'Looking up patient');

      try {
        const params = new URLSearchParams();
        if (input.phoneNumber) params.set('phone', input.phoneNumber);
        if (input.dateOfBirth) params.set('dob', input.dateOfBirth);
        if (input.lastName) params.set('lastName', input.lastName);

        const patient = await callBackend<PatientInfo | null>(
          context,
          `/api/patients/lookup?${params.toString()}`,
          'GET'
        );

        if (patient) {
          context.stateMachine.setPatientContext({
            id: patient.id,
            firstName: patient.firstName,
            lastName: patient.lastName,
            dateOfBirth: patient.dateOfBirth,
            phoneNumber: patient.phoneNumber,
            email: patient.email,
            verified: true,
          });
        }

        return patient;
      } catch (error) {
        logger.error({ error }, 'Failed to lookup patient');
        return null;
      }
    },
  };
}

// Confirm Appointment Tool
const confirmAppointmentSchema = z.object({
  appointmentId: z.string(),
  patientId: z.string(),
});

type ConfirmAppointmentInput = z.infer<typeof confirmAppointmentSchema>;

interface AppointmentResult {
  success: boolean;
  appointmentId: string;
  scheduledAt: string;
  providerName: string;
  message: string;
}

function createConfirmAppointmentTool(context: ToolContext): ToolDefinition {
  return {
    name: 'confirm_appointment',
    description: 'Confirm an existing appointment. Requires patient verification first.',
    parameters: {
      type: 'object',
      properties: {
        appointmentId: {
          type: 'string',
          description: 'The appointment ID to confirm',
        },
        patientId: {
          type: 'string',
          description: 'The verified patient ID',
        },
      },
      required: ['appointmentId', 'patientId'],
    },
    execute: async (rawInput: Record<string, unknown>) => {
      const input = rawInput as ConfirmAppointmentInput;
      const patientContext = context.stateMachine.getContext().patient;

      if (!patientContext.verified) {
        return {
          success: false,
          appointmentId: input.appointmentId,
          scheduledAt: '',
          providerName: '',
          message: 'Patient must be verified before confirming appointment',
        };
      }

      logger.info({ input }, 'Confirming appointment');

      try {
        const result = await callBackend<AppointmentResult>(
          context,
          `/api/appointments/${input.appointmentId}/confirm`,
          'POST',
          { patientId: input.patientId }
        );

        context.stateMachine.setAppointmentContext({
          id: input.appointmentId,
          status: 'confirmed',
          scheduledAt: new Date(result.scheduledAt),
          providerName: result.providerName,
        });

        return result;
      } catch (error) {
        logger.error({ error }, 'Failed to confirm appointment');
        return {
          success: false,
          appointmentId: input.appointmentId,
          scheduledAt: '',
          providerName: '',
          message: `Failed to confirm appointment: ${error}`,
        };
      }
    },
  };
}

// Reschedule Appointment Tool
const rescheduleAppointmentSchema = z.object({
  appointmentId: z.string(),
  patientId: z.string(),
  newDateTime: z.string(),
  reason: z.string().optional(),
});

type RescheduleAppointmentInput = z.infer<typeof rescheduleAppointmentSchema>;

function createRescheduleAppointmentTool(context: ToolContext): ToolDefinition {
  return {
    name: 'reschedule_appointment',
    description: 'Reschedule an existing appointment to a new date/time. Requires patient verification first.',
    parameters: {
      type: 'object',
      properties: {
        appointmentId: {
          type: 'string',
          description: 'The appointment ID to reschedule',
        },
        patientId: {
          type: 'string',
          description: 'The verified patient ID',
        },
        newDateTime: {
          type: 'string',
          description: 'The new date and time in ISO 8601 format',
        },
        reason: {
          type: 'string',
          description: 'Optional reason for rescheduling',
        },
      },
      required: ['appointmentId', 'patientId', 'newDateTime'],
    },
    execute: async (rawInput: Record<string, unknown>) => {
      const input = rawInput as RescheduleAppointmentInput;
      const patientContext = context.stateMachine.getContext().patient;

      if (!patientContext.verified) {
        return {
          success: false,
          appointmentId: input.appointmentId,
          scheduledAt: '',
          providerName: '',
          message: 'Patient must be verified before rescheduling appointment',
        };
      }

      logger.info({ input }, 'Rescheduling appointment');

      try {
        const result = await callBackend<AppointmentResult>(
          context,
          `/api/appointments/${input.appointmentId}/reschedule`,
          'PUT',
          {
            patientId: input.patientId,
            newDateTime: input.newDateTime,
            reason: input.reason,
          }
        );

        context.stateMachine.setAppointmentContext({
          id: input.appointmentId,
          status: 'rescheduled',
          scheduledAt: new Date(result.scheduledAt),
          providerName: result.providerName,
        });

        return result;
      } catch (error) {
        logger.error({ error }, 'Failed to reschedule appointment');
        return {
          success: false,
          appointmentId: input.appointmentId,
          scheduledAt: '',
          providerName: '',
          message: `Failed to reschedule appointment: ${error}`,
        };
      }
    },
  };
}

// Cancel Appointment Tool
const cancelAppointmentSchema = z.object({
  appointmentId: z.string(),
  patientId: z.string(),
  reason: z.string().optional(),
});

type CancelAppointmentInput = z.infer<typeof cancelAppointmentSchema>;

function createCancelAppointmentTool(context: ToolContext): ToolDefinition {
  return {
    name: 'cancel_appointment',
    description: 'Cancel an existing appointment. Requires patient verification first.',
    parameters: {
      type: 'object',
      properties: {
        appointmentId: {
          type: 'string',
          description: 'The appointment ID to cancel',
        },
        patientId: {
          type: 'string',
          description: 'The verified patient ID',
        },
        reason: {
          type: 'string',
          description: 'Optional reason for cancellation',
        },
      },
      required: ['appointmentId', 'patientId'],
    },
    execute: async (rawInput: Record<string, unknown>) => {
      const input = rawInput as CancelAppointmentInput;
      const patientContext = context.stateMachine.getContext().patient;

      if (!patientContext.verified) {
        return {
          success: false,
          appointmentId: input.appointmentId,
          scheduledAt: '',
          providerName: '',
          message: 'Patient must be verified before cancelling appointment',
        };
      }

      logger.info({ input }, 'Cancelling appointment');

      try {
        const result = await callBackend<AppointmentResult>(
          context,
          `/api/appointments/${input.appointmentId}/cancel`,
          'DELETE',
          {
            patientId: input.patientId,
            reason: input.reason,
          }
        );

        context.stateMachine.setAppointmentContext({
          id: input.appointmentId,
          status: 'cancelled',
        });

        return result;
      } catch (error) {
        logger.error({ error }, 'Failed to cancel appointment');
        return {
          success: false,
          appointmentId: input.appointmentId,
          scheduledAt: '',
          providerName: '',
          message: `Failed to cancel appointment: ${error}`,
        };
      }
    },
  };
}

export function getTools(context: ToolContext): ToolDefinition[] {
  return [
    createLookupPatientTool(context),
    createConfirmAppointmentTool(context),
    createRescheduleAppointmentTool(context),
    createCancelAppointmentTool(context),
  ];
}
