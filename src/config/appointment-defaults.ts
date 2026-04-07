/**
 * Default appointment variables for testing and development.
 * In production, these will be fetched from the database.
 */

export interface AppointmentVariables {
  // Patient info
  first_name: string;
  last_name: string;
  mrn: string;
  phone_number: string;

  // Provider info
  provider_first_name: string;
  provider_last_name: string;
  provider_specialty: string;

  // Appointment details
  appointment_date: string;
  appointment_time: string;
  visit_reason: string;

  // Caretaker authorization
  authorized_caretakers: string[];
}

/**
 * Default test values matching ElevenLabs configuration
 */
export const DEFAULT_APPOINTMENT_VARIABLES: AppointmentVariables = {
  // Patient info (from screenshot)
  first_name: 'John',
  last_name: 'Smith',
  mrn: '101286396013542',
  phone_number: '12129698870',

  // Provider info
  provider_first_name: 'Julio',
  provider_last_name: 'Vega',
  provider_specialty: 'Neurology',

  // Appointment details
  appointment_date: 'January 6',
  appointment_time: '11:30 AM',
  visit_reason: 'Follow Up',

  // Authorization
  authorized_caretakers: [],
};

/**
 * Business configuration
 */
export const BUSINESS_CONFIG = {
  name: 'Bon Leven',
  pronunciation: 'Bon Leh-ven',
  phone: '201-880-6080',
  phone_pronunciation: 'Two-Zero-One, Eight-Eight-Zero, Six-Zero-Eight-Zero',
  address: {
    text: '255 West Spring Valley Avenue, Suite 102, Maywood, New Jersey',
    pronunciation: 'Two-Five-Five West Spring Valley Avenue, Suite One-Oh-Two, Maywood, New Jersey',
  },
  hours: {
    days: 'Monday through Friday',
    hours: '8:00 AM to 5:00 PM Eastern Time',
  },
};

/**
 * Replace template variables in a string
 */
export function substituteVariables(
  template: string,
  variables: AppointmentVariables
): string {
  let result = template;

  // Replace all {{variable}} patterns
  Object.entries(variables).forEach(([key, value]) => {
    const pattern = new RegExp(`\\{\\{${key}\\}\\}`, 'g');
    result = result.replace(pattern, String(value));
  });

  return result;
}

/**
 * Get current time-based greeting
 */
export function getTimeBasedGreeting(): string {
  const hour = new Date().getHours();

  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}
