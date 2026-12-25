/** A page that nobody designed. In a module of its own, as it takes the part of the library that reads data. */
import { recommendDashboard, type AnySpec } from 'graphein';
import { rng } from './data';

const PRODUCTS: [product: string, price: number, share: number][] = [
  ['Desk lamp', 49, 0.26],
  ['Office chair', 219, 0.2],
  ['Standing desk', 449, 0.14],
  ['Monitor arm', 99, 0.22],
  ['Bookshelf', 159, 0.18],
];
const REGIONS: [region: string, share: number][] = [['North', 0.32], ['West', 0.28], ['South', 0.24], ['East', 0.16]];
const CHANNELS: [channel: string, share: number][] = [['Online', 0.58], ['Store', 0.3], ['Phone', 0.12]];

/** 600 rows as an order system exports them. */
function orders() {
  const r = rng(14);
  const pick = <T extends [string, ...unknown[]]>(options: T[]): T => {
    let left = r();
    return options.find((option) => (left -= option[option.length - 1] as number) < 0) ?? options[0];
  };
  return Array.from({ length: 600 }, (_, i) => {
    const day = Math.floor((1 - (1 - i / 600) ** 1.12) * 365);
    const [product, price] = pick(PRODUCTS);
    const quantity = 1 + Math.floor(r() ** 3 * 5);
    return {
      order_id: `SO-${20_410 + i}`,
      order_date: new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10),
      region: pick(REGIONS)[0],
      channel: pick(CHANNELS)[0],
      product,
      quantity,
      revenue: Math.round(price * quantity * (1 - Math.floor(r() * 4) * 0.05) * 100) / 100,
    };
  });
}

export const recommendedPage = (): AnySpec => recommendDashboard(orders(), { title: 'Orders in 2025' })!.spec;
