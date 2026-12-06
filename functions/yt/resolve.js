// GET /yt/resolve?ids=a,b → { a: { title, artist, type } | null }
import { resolve, many } from '../../server/innertube.js';
export const onRequestGet = ({ request }) => many(request, resolve);
