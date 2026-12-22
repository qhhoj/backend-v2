export class ActivationResponse {
  /**
   * True when the organization chosen at signup filled up before the activation.
   * The account is active, but it is not a member of that organization.
   */
  organizationFull!: boolean;
  /**
   * True when a password-reset link was mailed, because the password chosen at
   * signup was voided. False when the account had no such password or the mail
   * failed.
   */
  passwordResetSent!: boolean;
  /**
   * True when the password chosen at signup was voided and cannot sign in, even
   * if the reset mail failed. False when the account had no such password.
   */
  passwordVoided!: boolean;
}
