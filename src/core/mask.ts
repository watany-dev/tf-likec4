// Every 12 digits in a row, from the left, may be an account ID, whatever digits are beside them.
const ACCOUNT_ID = /[0-9]{12}/g;

export function maskAccountIds(text: string): string {
  return text.replace(ACCOUNT_ID, "************");
}
