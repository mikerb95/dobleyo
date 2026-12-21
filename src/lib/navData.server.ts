/**
 * Datos reales de los paneles del mega menú: cafés, cacao, kits de regalo,
 * artículos recientes, filtros de la tienda y descuento de suscripción.
 *
 * Solo servidor (consulta la BD). Una caché en memoria de 5 minutos evita
 * repetir las consultas en cada página: el menú no necesita precios al
 * segundo y la función de Vercel reutiliza la instancia entre visitas.
 * Si la BD no responde, los paneles reciben listas vacías y se acomodan.
 */

export interface NavProduct {
  id: string;
  /** Para la URL de la ficha (/producto/:slug); el carrito usa el id. */
  slug: string | null;
  name: string;
  category: string;
  origin: string | null;
  process: string | null;
  price: number;
  image: string | null;
  weight: number | null;
  weightUnit: string | null;
  stock: number | null;
}

export interface NavPost {
  slug: string;
  title: string;
  excerpt: string | null;
  cover: string | null;
  readingMin: number | null;
}

export interface NavData {
  coffees: NavProduct[];
  cacao: NavProduct[];
  kits: NavProduct[];
  accessories: number;
  posts: NavPost[];
  origins: string[];
  processes: string[];
  /** Igual que server/routes/subscriptions.js (DEFAULT_DISCOUNT). */
  discount: number;
}

const TTL_MS = 5 * 60 * 1000;
let cache: { at: number; data: NavData } | null = null;

const EMPTY = (discount: number): NavData => ({
  coffees: [],
  cacao: [],
  kits: [],
  accessories: 0,
  posts: [],
  origins: [],
  processes: [],
  discount,
});

const toProduct = (p: any): NavProduct => ({
  id: String(p.id),
  slug: p.slug ?? null,
  name: String(p.name),
  category: String(p.category ?? ''),
  origin: p.origin ?? null,
  process: p.process ?? null,
  price: Number(p.price) || 0,
  image: p.image_url ?? null,
  weight: p.weight != null ? Number(p.weight) : null,
  weightUnit: p.weight_unit ?? null,
  stock: p.stock_quantity != null ? Number(p.stock_quantity) : null,
});

/** "Isnos, Huila" → "Isnos": el municipio basta en un atajo. */
const town = (origin: string) => origin.split(',')[0].trim();

export async function getNavData(): Promise<NavData> {
  const discount = parseInt(process.env.SUBSCRIPTION_DISCOUNT_PERCENT || '10', 10);
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;

  try {
    const { query } = await import('../../server/db.js');
    const [products, posts] = await Promise.all([
      query(
        `SELECT id, slug, name, category, origin, process, price, image_url, weight, weight_unit,
                stock_quantity, is_gift_set
         FROM products
         WHERE is_active = 1
         ORDER BY is_bestseller DESC, rating DESC, price DESC`
      ),
      query(
        `SELECT slug, title, excerpt, cover_image_url, reading_time_min
         FROM blog_posts WHERE is_published = 1
         ORDER BY published_at DESC LIMIT 3`
      ),
    ]);

    const rows = products.rows as any[];
    const coffees = rows.filter((p) => p.category === 'cafe' && !p.is_gift_set).map(toProduct);
    const data: NavData = {
      coffees,
      cacao: rows.filter((p) => p.category === 'cacao' && !p.is_gift_set).map(toProduct),
      kits: rows.filter((p) => Number(p.is_gift_set) === 1).map(toProduct),
      accessories: rows.filter((p) => p.category === 'accesorio').length,
      posts: (posts.rows as any[]).map((p) => ({
        slug: String(p.slug),
        title: String(p.title),
        excerpt: p.excerpt ?? null,
        cover: p.cover_image_url ?? null,
        readingMin: p.reading_time_min != null ? Number(p.reading_time_min) : null,
      })),
      origins: [...new Set(coffees.map((c) => c.origin).filter(Boolean).map((o) => town(o as string)))],
      processes: [...new Set(coffees.map((c) => c.process).filter(Boolean) as string[])],
      discount,
    };
    cache = { at: Date.now(), data };
    return data;
  } catch (_) {
    // BD no disponible: paneles sin productos, sin romper la página.
    return EMPTY(discount);
  }
}
