import { sealForKey, walletCiphertext, isCompactSealed } from './sealedText';

const ethUtil = require('ethereumjs-util');
const sigUtil = require('eth-sig-util');

export async function getEncryptionPublicKey(account) {
  return await window.ethereum.request({
    method: 'eth_getEncryptionPublicKey',
    params: [account],
  });
}

export function encrypt(encryptPublicKey, data) {
  let encoded = ethUtil.bufferToHex(
    Buffer.from(JSON.stringify(
      sigUtil.encrypt(
        encryptPublicKey,
        { data: JSON.stringify(data) },
        'x25519-xsalsa20-poly1305'
      )
    ), 'utf8')
  );
  return encoded;
}

// Encrypts a fixed-width text of sealedText.js for the key, in the compact form of one fixed length
export function encryptText(encryptPublicKey, text) {
  return sealForKey(encryptPublicKey, text);
}

// True for a string encrypted for a wallet's key, in either form
export function isEncrypted(text) {
  return typeof text === 'string' && (text.startsWith('0x') || isCompactSealed(text));
}

// A compact string is given to the wallet as the hex of its JSON envelope
export function decrypt(account, encodedData) {
  return window.ethereum.request({method: 'eth_decrypt', params: [walletCiphertext(encodedData), account]});
}
