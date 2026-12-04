import type { Role } from "./tokens";

/** Where each role lands after login, and where the proxy sends a user who opened the other role's screen. */
export const HOME: Record<Role, string> = {
  therapist: "/therapist/schedule",
  patient: "/patient/booking",
};
