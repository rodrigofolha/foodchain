import { walletCiphertext } from './sealedText';

// A compact string is given to the wallet as the hex of its JSON envelope
export async function decrypt(account, encodedData) {
  let data = await window.ethereum.request({method: 'eth_decrypt', params: [walletCiphertext(encodedData), account]});
  return data;
}