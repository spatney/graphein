/**
 * The validator as a live chart loads it: on demand, when its spec is edited in
 * the DOM or its debug view opens, so that pages which only draw charts don't
 * download it. The build bundles this module into one self-contained file, because
 * a bundler can't split off modules that the package's entry point also reaches.
 */

export { validateSpec } from '../spec/validate';
