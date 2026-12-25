import { Link } from 'react-router-dom';
import { usePageTitle } from '../lib/title';

export function NotFound() {
  usePageTitle('Not found · Graphein');
  return (
    <div className="max-w-xl px-5 py-12">
      <h1 className="title text-34">There is no page here</h1>
      <p className="mt-3 text-16">The address may be mistyped, or the page may have moved.</p>
      <p className="mt-6">
        <Link to="/" className="button" data-primary>
          Go to the gallery
        </Link>
      </p>
    </div>
  );
}
