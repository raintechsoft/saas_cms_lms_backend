import { randomInt } from "node:crypto";

// Unambiguous characters only (no 0/O, 1/l/I) so the password is easy to share.
const TEMP_PASSWORD_CHARSET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generateTempPassword(length = 10) {
  let password = "";
  for (let i = 0; i < length; i += 1) {
    password += TEMP_PASSWORD_CHARSET[randomInt(TEMP_PASSWORD_CHARSET.length)];
  }
  return password;
}
