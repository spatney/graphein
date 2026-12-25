import { lazy } from 'react';
import { HashRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { Gallery } from './gallery/Gallery';
import { NotFound } from './shell/NotFound';
import { Shell } from './shell/Shell';

const Editor = lazy(() => import('./editor/Editor').then((module) => ({ default: module.Editor })));
const Guides = lazy(() => import('./guides/Guides').then((module) => ({ default: module.Guides })));
const Reference = lazy(() => import('./reference/Reference').then((module) => ({ default: module.Reference })));
const Agents = lazy(() => import('./agents/Agents').then((module) => ({ default: module.Agents })));

/** Addresses the site used to have. */
const MOVED: Record<string, string> = {
  '/charts': '/',
  '/playground': '/edit',
  '/learn': '/guides',
  '/packages': '/guides/get-started',
  '/react': '/guides/get-started',
  '/agent-apis': '/reference',
  '/mcp': '/agents',
  '/ssr': '/agents',
};

function OldChapter() {
  const { id } = useParams();
  return <Navigate to={`/guides/tutorial/${id}`} replace />;
}

export function App() {
  return (
    <HashRouter>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Gallery />} />
          <Route path="charts/:id" element={<Editor />} />
          <Route path="edit" element={<Editor />} />
          <Route path="guides/tutorial/:chapter" element={<Guides />} />
          <Route path="guides/:id?" element={<Guides />} />
          <Route path="reference/:type?/:option?" element={<Reference />} />
          <Route path="agents" element={<Agents />} />
          {Object.entries(MOVED).map(([from, to]) => (
            <Route key={from} path={from} element={<Navigate to={to} replace />} />
          ))}
          <Route path="learn/:id" element={<OldChapter />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}
