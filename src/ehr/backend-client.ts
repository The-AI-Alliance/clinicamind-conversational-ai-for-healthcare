import { getConfig } from '../config/config.js';
import { createChildLogger } from '../observability/logger.js';

const logger = createChildLogger({ module: 'backend-client' });

export interface Patient {
  id: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  phoneNumber: string;
  email?: string;
}

export interface Appointment {
  id: string;
  patientId: string;
  providerId: string;
  providerName: string;
  scheduledAt: string;
  duration: number;
  type: string;
  status: 'scheduled' | 'confirmed' | 'cancelled' | 'completed' | 'no-show';
  notes?: string;
}

export interface Provider {
  id: string;
  name: string;
  specialty: string;
  availableSlots?: string[];
}

export interface ConversationRecord {
  id: string;
  callId: string;
  patientId?: string;
  startedAt: string;
  endedAt?: string;
  direction: 'inbound' | 'outbound';
  status: 'active' | 'completed' | 'failed';
  transcript: Array<{
    role: 'user' | 'assistant';
    content: string;
    timestamp: string;
  }>;
  recordingUrl?: string;
  metadata?: Record<string, unknown>;
}

export interface VoiceEvent {
  type: string;
  callId: string;
  timestamp: string;
  data: Record<string, unknown>;
}

export class BackendClient {
  private baseUrl: string;
  private apiKey?: string;

  constructor() {
    const config = getConfig();
    this.baseUrl = config.backend.url;
    this.apiKey = config.backend.apiKey;
  }

  private async request<T>(
    endpoint: string,
    options?: RequestInit
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options?.headers as Record<string, string>) ?? {}),
    };

    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const url = `${this.baseUrl}${endpoint}`;

    logger.debug({ method: options?.method ?? 'GET', url }, 'Backend request');

    const response = await fetch(url, {
      ...options,
      headers,
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error(
        { status: response.status, error: errorText, url },
        'Backend request failed'
      );
      throw new Error(`Backend request failed: ${response.status} ${errorText}`);
    }

    return response.json() as Promise<T>;
  }

  // Patient APIs
  async lookupPatient(params: {
    phoneNumber?: string;
    dateOfBirth?: string;
    lastName?: string;
  }): Promise<Patient | null> {
    const searchParams = new URLSearchParams();
    if (params.phoneNumber) searchParams.set('phone', params.phoneNumber);
    if (params.dateOfBirth) searchParams.set('dob', params.dateOfBirth);
    if (params.lastName) searchParams.set('lastName', params.lastName);

    try {
      return await this.request<Patient>(
        `/api/patients/lookup?${searchParams.toString()}`
      );
    } catch {
      return null;
    }
  }

  async getPatient(patientId: string): Promise<Patient | null> {
    try {
      return await this.request<Patient>(`/api/patients/${patientId}`);
    } catch {
      return null;
    }
  }

  // Appointment APIs
  async getPatientAppointments(patientId: string): Promise<Appointment[]> {
    return this.request<Appointment[]>(
      `/api/patients/${patientId}/appointments`
    );
  }

  async getUpcomingAppointment(patientId: string): Promise<Appointment | null> {
    const appointments = await this.getPatientAppointments(patientId);
    const upcoming = appointments
      .filter((a) => a.status === 'scheduled' || a.status === 'confirmed')
      .filter((a) => new Date(a.scheduledAt) > new Date())
      .sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());

    return upcoming[0] ?? null;
  }

  async confirmAppointment(
    appointmentId: string,
    patientId: string
  ): Promise<Appointment> {
    return this.request<Appointment>(
      `/api/appointments/${appointmentId}/confirm`,
      {
        method: 'POST',
        body: JSON.stringify({ patientId }),
      }
    );
  }

  async rescheduleAppointment(
    appointmentId: string,
    patientId: string,
    newDateTime: string,
    reason?: string
  ): Promise<Appointment> {
    return this.request<Appointment>(
      `/api/appointments/${appointmentId}/reschedule`,
      {
        method: 'PUT',
        body: JSON.stringify({ patientId, newDateTime, reason }),
      }
    );
  }

  async cancelAppointment(
    appointmentId: string,
    patientId: string,
    reason?: string
  ): Promise<Appointment> {
    return this.request<Appointment>(
      `/api/appointments/${appointmentId}/cancel`,
      {
        method: 'DELETE',
        body: JSON.stringify({ patientId, reason }),
      }
    );
  }

  async getAvailableSlots(
    providerId: string,
    startDate: string,
    endDate: string
  ): Promise<string[]> {
    const params = new URLSearchParams({
      providerId,
      startDate,
      endDate,
    });

    return this.request<string[]>(`/api/appointments/available?${params.toString()}`);
  }

  // Provider APIs
  async getProvider(providerId: string): Promise<Provider | null> {
    try {
      return await this.request<Provider>(`/api/providers/${providerId}`);
    } catch {
      return null;
    }
  }

  async listProviders(): Promise<Provider[]> {
    return this.request<Provider[]>('/api/providers');
  }

  // Conversation APIs
  async createConversation(
    callId: string,
    direction: 'inbound' | 'outbound',
    patientId?: string
  ): Promise<ConversationRecord> {
    return this.request<ConversationRecord>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({
        callId,
        direction,
        patientId,
        startedAt: new Date().toISOString(),
        status: 'active',
        transcript: [],
      }),
    });
  }

  async updateConversation(
    conversationId: string,
    updates: Partial<ConversationRecord>
  ): Promise<ConversationRecord> {
    return this.request<ConversationRecord>(
      `/api/conversations/${conversationId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(updates),
      }
    );
  }

  async addTranscriptTurn(
    conversationId: string,
    turn: { role: 'user' | 'assistant'; content: string; timestamp: string }
  ): Promise<void> {
    await this.request(`/api/conversations/${conversationId}/transcript`, {
      method: 'POST',
      body: JSON.stringify(turn),
    });
  }

  async completeConversation(
    conversationId: string,
    recordingUrl?: string
  ): Promise<ConversationRecord> {
    return this.request<ConversationRecord>(
      `/api/conversations/${conversationId}/complete`,
      {
        method: 'POST',
        body: JSON.stringify({
          endedAt: new Date().toISOString(),
          status: 'completed',
          recordingUrl,
        }),
      }
    );
  }

  // Event publishing
  async publishEvent(event: VoiceEvent): Promise<void> {
    await this.request('/api/events/voice', {
      method: 'POST',
      body: JSON.stringify(event),
    });

    logger.debug({ eventType: event.type, callId: event.callId }, 'Event published');
  }

  async publishCallStarted(callId: string, data: Record<string, unknown>): Promise<void> {
    await this.publishEvent({
      type: 'voice.call.started',
      callId,
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishCallCompleted(callId: string, data: Record<string, unknown>): Promise<void> {
    await this.publishEvent({
      type: 'voice.call.completed',
      callId,
      timestamp: new Date().toISOString(),
      data,
    });
  }

  async publishCallFailed(callId: string, error: string): Promise<void> {
    await this.publishEvent({
      type: 'voice.call.failed',
      callId,
      timestamp: new Date().toISOString(),
      data: { error },
    });
  }

  async publishAppointmentAction(
    callId: string,
    action: 'confirmed' | 'rescheduled' | 'cancelled',
    appointmentId: string
  ): Promise<void> {
    await this.publishEvent({
      type: `voice.appointment.${action}`,
      callId,
      timestamp: new Date().toISOString(),
      data: { appointmentId },
    });
  }
}

let instance: BackendClient | null = null;

export function getBackendClient(): BackendClient {
  if (!instance) {
    instance = new BackendClient();
  }
  return instance;
}
