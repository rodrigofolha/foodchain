import { walletCiphertext, isCompactSealed } from './sealedText';


export async function getEncryptionPublicKey(account) {
  return await window.ethereum.request({
    method: 'eth_getEncryptionPublicKey',
    params: [account],
  });
}

// True for a string encrypted for a wallet's key, in either form
export function isEncrypted(text) {
  return typeof text === 'string' && (text.startsWith('0x') || isCompactSealed(text));
}

// A compact string is given to the wallet as the hex of its JSON envelope
export function decrypt(account, encodedData) {
  return window.ethereum.request({method: 'eth_decrypt', params: [walletCiphertext(encodedData), account]});
}
