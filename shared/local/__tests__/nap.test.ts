import { describe, expect, it } from 'vitest';
import { checkNapPage, napPageUrls, normAddress, phonesIn, samePhone, streetLine } from '../nap.js';

const want = { name: 'Brewline', address: '12 Harbour St, Suite 4', city: 'Leith', phone: '+44 131 555 0100' };
const ld = (o: object) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;

describe('phones and addresses', () => {
  it('treats country codes and trunk zeros as the same line', () => {
    expect(samePhone('+44 131 555 0100', '0131 555 0100')).toBe(true);
    expect(samePhone('0131 555 0100', '0131 555 0199')).toBe(false);
    expect(samePhone('2024', '2024')).toBe(false);
  });
  it('reads abbreviations and drops the unit', () => {
    expect(normAddress('12 Harbour St.')).toBe('12 harbour street');
    expect(streetLine('12 Harbour St, Suite 4')).toBe('12 harbour street');
  });
  it('finds tel: links and phone-shaped text, not years or prices', () => {
    const html = '<a href="tel:+441315550100">Call</a>';
    expect(phonesIn(html, 'Since 2019. Machines from 1,299.00. Or call 0131 555 0199')).toEqual(['+441315550100', '0131 555 0199']);
  });
});

describe('checkNapPage', () => {
  it('passes a page that shows everything and whose markup agrees', () => {
    const html = `<body>Brewline, 12 Harbour Street, Leith. Call 0131 555 0100.</body>${ld({ '@type': 'CafeOrCoffeeShop', telephone: '+44 131 555 0100', address: { streetAddress: '12 Harbour St' } })}`;
    const f = checkNapPage('https://brewline.example/', 200, html, want);
    expect(f).toMatchObject({ showsName: true, showsAddress: true, showsPhone: true, otherPhones: [], schema: 'matches' });
  });
  it('flags another number and markup that disagrees', () => {
    const html = `<body>Brewline. Call 0131 555 0199.</body>${ld({ '@type': 'LocalBusiness', telephone: '0131 555 0199', address: '3 Old Road' })}`;
    const f = checkNapPage('https://brewline.example/contact', 200, html, want);
    expect(f.showsAddress).toBe(false);
    expect(f.showsPhone).toBe(false);
    expect(f.otherPhones).toEqual(['0131 555 0199']);
    expect(f.schema).toBe('differs');
    expect(f.schemaDiffers).toEqual(['telephone 0131 555 0199', 'address 3 Old Road']);
  });
  it('records an unreachable page without guessing', () => {
    expect(checkNapPage('https://brewline.example/visit', 0, '', want)).toMatchObject({ status: 0, showsName: false, schema: 'missing' });
  });
});

describe('napPageUrls', () => {
  it('uses the config list when there is one', () => {
    expect(napPageUrls('brewline.example', { ...want, napPages: ['/', '/find-us'] }, [])).toEqual(['https://brewline.example/', 'https://brewline.example/find-us']);
  });
  it('otherwise takes the home page and contact-like pages', () => {
    expect(napPageUrls('brewline.example', want, ['https://brewline.example/beans', 'https://brewline.example/contact'])).toEqual([
      'https://brewline.example/',
      'https://brewline.example/contact',
    ]);
  });
});
