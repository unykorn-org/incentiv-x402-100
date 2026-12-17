// Deny-list of Vault/ERC-8004 owner addresses isolated from merchant payTo settlement.
// Nothing may be sent to these as merchant payTo; ladder rungs paying to them are BLOCKED and never fired.
export const VAULT_NON_PAYTO_DENYLIST = new Set(['0xfcc1d28ad797d65cddb2a7219c5be6b062653cb3']);
export const DENIED = VAULT_NON_PAYTO_DENYLIST;
export const DENY_SOURCE = 'VAULT_NON_PAYTO_DENYLIST (Vault/ERC-8004 owner wallet isolated from merchant payTo settlement)';
export const isDenied = (a) => typeof a === 'string' && DENIED.has(a.toLowerCase());
