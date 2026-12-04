const crypto = require('node:crypto');

const KDF = 'scrypt-32768-8-1';
const questions = Object.freeze([
  '我第一所学校的名称是什么？',
  '我童年居住的城市是什么？',
  '我最早使用的电脑品牌是什么？',
  '我喜欢的第一本书或电影是什么？',
  '我的第一个宠物叫什么？'
]);

function answerText(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('密保答案不能为空');
  return value.trim().normalize('NFKC');
}

function recoveryMaterial(question, salt, key) {
  if (typeof question !== 'string' || !question.trim() || question.length > 200 || /[\x00-\x1f]/.test(question)) throw new Error('密保问题请填写 1 至 200 个字符');
  return { question: question.trim(), salt: salt.toString('base64'), key: key.toString('base64') };
}

function validRecovery(value) {
  if (!value || value.version !== 1 || value.kdf !== KDF || typeof value.question !== 'string' || !value.question || value.question.length > 200 || /[\x00-\x1f]/.test(value.question)) throw new Error('未设置密保问题，无法通过密保重设口令');
  for (const [name, length] of [['salt', 16], ['iv', 12], ['tag', 16], ['data', 32]]) if (typeof value[name] !== 'string' || Buffer.from(value[name], 'base64').length !== length) throw new Error('密保恢复信息已损坏');
  return value;
}

function aad(envelope, question, salt) {
  return Buffer.from(JSON.stringify(['ternest-recovery', 1, envelope.vaultId, envelope.salt, question, salt, KDF]));
}

function wrapRecovery(material, key, envelope) {
  const iv = crypto.randomBytes(12);
  const recoveryKey = Buffer.from(material.key, 'base64');
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', recoveryKey, iv);
    cipher.setAAD(aad(envelope, material.question, material.salt));
    const data = Buffer.concat([cipher.update(key), cipher.final()]);
    return { version: 1, question: material.question, salt: material.salt, kdf: KDF, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
  } finally { recoveryKey.fill(0); }
}

function unwrapRecovery(envelope, recoveryKey) {
  const value = validRecovery(envelope.recovery);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', recoveryKey, Buffer.from(value.iv, 'base64'));
    decipher.setAAD(aad(envelope, value.question, value.salt));
    decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]);
  } catch { throw new Error('密保答案错误，或恢复信息已损坏'); }
}

module.exports = { questions, answerText, recoveryMaterial, validRecovery, wrapRecovery, unwrapRecovery };
