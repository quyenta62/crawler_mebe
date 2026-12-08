import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containsLink, contentFingerprint } from '../src/facebook/post-filter';

test('containsLink recognises URLs with and without a scheme', () => {
  for (const text of [
    'xem https://shopee.vn/abc',
    'http://a.b',
    'vào www.tiki.vn mua',
    'shopee.vn/abc',
    'đặt hàng tại Shopee.VN nhé',
    'bit.ly/3xyz',
    'zalo.me/0900000000',
    'youtu.be/abc',
    'tham khảo [bài này](https://example.org/x)',
    'fb://group/123',
  ]) {
    assert.equal(containsLink(text), true, text);
  }
});

test('containsLink leaves ordinary text, prices, e-mail and glued Vietnamese words alone', () => {
  for (const text of [
    'Pass xe đẩy giá 1.500.000đ, ship COD',
    'Liên hệ abc@gmail.com',
    'Còn ạ.Com nào cũng được',
    'Bé 6.5kg, cao 65.5cm',
    'Ok.Mình lấy nhé',
    'Pass lại... inbox em',
    '',
    null,
  ]) {
    assert.equal(containsLink(text), false, String(text));
  }
});

test('contentFingerprint ignores case, punctuation, emoji and spacing', () => {
  const a = contentFingerprint('Pass địu 290k, có ship COD!!');
  assert.equal(a, 'pass địu 290k có ship cod');
  assert.equal(contentFingerprint('  pass   ĐỊU 290k 😀 có ship cod '), a);
  assert.notEqual(contentFingerprint('Pass địu 300k có ship cod'), a);
  // Accents matter: "bán" and "ban" are different words.
  assert.notEqual(contentFingerprint('bán xe'), contentFingerprint('ban xe'));
  assert.equal(contentFingerprint('😀 !!!'), null);
  assert.equal(contentFingerprint(null), null);
});
