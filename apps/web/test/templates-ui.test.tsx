// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectTemplate } from '@thiran/shared';
import { NewProject } from '../src/components/NewProject';

const TEMPLATES: ProjectTemplate[] = [
  {
    id: 'pos',
    name: 'Point of Sale (POS)',
    nameTa: 'விற்பனை முனையம் (POS)',
    description: 'Starter POS',
    descriptionTa: 'POS தொடக்க வடிவம்.',
    techStack: ['Node.js'],
    commands: { build: ['node', 'scripts/build.mjs'], test: ['node', '--test'] },
    disclaimer: 'Starter POS only — no certified tax rules.',
  },
];

describe('NewProject template picker', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    localStorage.clear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows starter templates, displays disclaimer, and posts to /api/templates/scaffold', async () => {
    const created: Project = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Shop POS',
      description: 'Starter POS',
      techStack: ['Node.js'],
      workspacePath: '/work/shop-pos',
      commands: { build: ['node', 'scripts/build.mjs'], test: ['node', '--test'] },
      gitBranches: false,
      worktreeChecks: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    fetchMock.mockImplementation(async (url, init) => {
      const path = String(url);
      if (path === '/api/templates') {
        return new Response(JSON.stringify(TEMPLATES), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (path === '/api/templates/scaffold' && init?.method === 'POST') {
        return new Response(JSON.stringify(created), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
    });

    render(<NewProject />);

    const select = await screen.findByLabelText(/Starter template/);
    fireEvent.change(select, { target: { value: 'pos' } });

    expect(screen.getByText(/Starter POS only/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/பெயர்/), { target: { value: 'Shop POS' } });
    fireEvent.change(screen.getByLabelText(/Workspace path/), {
      target: { value: '/work/shop-pos' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Template-இல் project உருவாக்கு' }));

    await waitFor(() => {
      const scaffoldCall = fetchMock.mock.calls.find(
        ([u]) => String(u) === '/api/templates/scaffold',
      );
      expect(scaffoldCall).toBeTruthy();
      const payload = JSON.parse(String(scaffoldCall?.[1]?.body));
      expect(payload).toEqual({
        templateId: 'pos',
        name: 'Shop POS',
        workspacePath: '/work/shop-pos',
      });
    });
  });
});
