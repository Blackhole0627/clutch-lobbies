import { parsePixKey } from './pix-key';

describe('parsePixKey', () => {
  it('detects e-mail, phone and random keys', () => {
    expect(parsePixKey(' Jogador@Mail.com ')).toEqual({ type: 'EMAIL', value: 'jogador@mail.com' });
    expect(parsePixKey('+55 (11) 99999-8888')).toEqual({ type: 'PHONE', value: '+5511999998888' });
    expect(parsePixKey('123E4567-E89B-12D3-A456-426614174000')).toEqual({ type: 'PIX_CODE', value: '123e4567-e89b-12d3-a456-426614174000' });
  });

  it('validates CPF and CNPJ check digits', () => {
    expect(parsePixKey('111.444.777-35')).toEqual({ type: 'CPF', value: '11144477735' });
    expect(parsePixKey('111.444.777-36')).toBeNull();
    expect(parsePixKey('11.222.333/0001-81')).toEqual({ type: 'CNPJ', value: '11222333000181' });
    expect(parsePixKey('11111111111')).toBeNull();
  });

  it('rejects empty or unknown values', () => {
    expect(parsePixKey('')).toBeNull();
    expect(parsePixKey('abc')).toBeNull();
    expect(parsePixKey('+12')).toBeNull();
  });
});
