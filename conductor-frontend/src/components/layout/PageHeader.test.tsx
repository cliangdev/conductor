import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PageTitleProvider, usePageTitle } from '@/contexts/PageTitleContext';
import { PageHeader, Breadcrumb } from './PageHeader';

describe('Breadcrumb', () => {
  it('renders ancestors as links and the current page as plain text', () => {
    render(
      <Breadcrumb
        items={[
          { label: 'Workflows', href: '/workflows' },
          { label: 'Ping Test', href: '/workflows/1' },
          { label: 'Run History' },
        ]}
      />
    );

    const workflows = screen.getByRole('link', { name: 'Workflows' });
    expect(workflows).toHaveAttribute('href', '/workflows');
    expect(screen.getByRole('link', { name: 'Ping Test' })).toBeInTheDocument();

    // The final crumb is the current page — not a link.
    expect(screen.queryByRole('link', { name: 'Run History' })).toBeNull();
    const current = screen.getByText('Run History');
    expect(current).toHaveAttribute('aria-current', 'page');
  });

  it('renders nothing when there are no items', () => {
    const { container } = render(<Breadcrumb items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('PageHeader', () => {
  it('renders the title, description and actions', () => {
    render(
      <PageHeader
        breadcrumbs={[{ label: 'Workflows', href: '/workflows' }, { label: 'Run History' }]}
        title="Run History"
        description="All runs"
        actions={<button>Run Now</button>}
      />
    );

    expect(screen.getByRole('heading', { name: 'Run History' })).toBeInTheDocument();
    expect(screen.getByText('All runs')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run Now' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Workflows' })).toHaveAttribute('href', '/workflows');
  });
});

describe('PageHeader responsive actions', () => {
  const overflow = [
    { label: 'Export', onSelect: vi.fn() },
    { label: 'Archive', onSelect: vi.fn() },
  ];

  it('keeps the primary action visible and puts the rest in an overflow menu below md', async () => {
    const user = userEvent.setup();
    render(
      <PageHeader title="Runs" primaryAction={<button>New run</button>} overflowActions={overflow} />
    );
    expect(screen.getByRole('button', { name: 'New run' })).toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: 'More actions' });
    expect(trigger.className).toContain('md:hidden');
    await user.click(trigger);
    const item = await screen.findByRole('menuitem', { name: 'Archive' });
    await user.click(item);
    expect(overflow[1].onSelect).toHaveBeenCalled();
  });

  it('renders overflow actions inline from md up', () => {
    render(<PageHeader title="Runs" primaryAction={<button>New run</button>} overflowActions={overflow} />);
    const inline = screen.getByRole('button', { name: 'Export' });
    expect(inline.className).toContain('hidden');
    expect(inline.className).toContain('md:inline-flex');
  });

  it('wraps plain actions so callers that do not opt in never overflow', () => {
    render(<PageHeader title="Runs" actions={<button>Run</button>} />);
    expect(screen.getByRole('button', { name: 'Run' }).parentElement?.className).toContain('flex-wrap');
  });

  it('publishes a string title for the navbar', () => {
    function Probe() {
      return <span data-testid="t">{usePageTitle()}</span>;
    }
    render(
      <PageTitleProvider>
        <PageHeader title="Runs" />
        <Probe />
      </PageTitleProvider>
    );
    expect(screen.getByTestId('t')).toHaveTextContent('Runs');
  });
});
