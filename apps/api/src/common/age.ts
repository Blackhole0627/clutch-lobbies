/** Returns the full years between the birth date and the reference date. */
export function ageInYears(dob: Date, now = new Date()): number {
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - dob.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < dob.getUTCDate())) age--;
  return age;
}

export function isAdult(dob: Date, now = new Date()): boolean {
  return ageInYears(dob, now) >= 18;
}
