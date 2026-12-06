// GET /yt/chorus?ids=a,b → { a: { start, end } | null }
import { chorus, many } from '../../server/innertube.js';
export const onRequestGet = ({ request }) => many(request, chorus);
