declare module 'node-forge' {
  export namespace pki {
    export namespace rsa {
      export type KeyPair = any;
      export type PrivateKey = any;
      export type PublicKey = any;
      export function generateKeyPair(
        options: any,
        cb: (err: any, keypair: KeyPair) => void
      ): void;
      export function setPublicKey(n: any, e: any): PublicKey;
    }
    export function publicKeyFromPem(pem: string): any;
    export function privateKeyFromPem(pem: string): any;
    export function publicKeyToPem(key: any): string;
    export function privateKeyToPem(key: any): string;
    export function encryptRsaOaep(key: any, bytes: any): any;
  }
  export const random: any;
  export const util: any;
  export const cipher: any;
  export const pkcs5: any;
  export const md: any;
  const _default: any;
  export default _default;
}
