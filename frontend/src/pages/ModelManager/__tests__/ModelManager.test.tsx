import userEvent from '@testing-library/user-event';
import { act, render, screen, waitFor, within } from '@/test-utils';
import {
  fetchHardwareInfo,
  fetchModelStatus,
  setupModelTier,
} from '@/api/api-functions';
import type { ModelEntry, ModelStatusResponse } from '@/types/models';
import { ModelManager } from '../ModelManager';

jest.mock('@/api/api-functions', () => ({
  fetchModelStatus: jest.fn(),
  fetchHardwareInfo: jest.fn(),
  setupModelTier: jest.fn(),
}));

const mockFetchModelStatus = fetchModelStatus as jest.MockedFunction<
  typeof fetchModelStatus
>;
const mockFetchHardwareInfo = fetchHardwareInfo as jest.MockedFunction<
  typeof fetchHardwareInfo
>;
const mockSetupModelTier = setupModelTier as jest.MockedFunction<
  typeof setupModelTier
>;

// jsdom has no EventSource; this stand-in lets a test push progress events.
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closed = false;

  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }

  emit(payload: object) {
    act(() => {
      this.onmessage?.({ data: JSON.stringify(payload) });
    });
  }

  close() {
    this.closed = true;
  }
}

const entry = (
  feature: ModelEntry['feature'],
  tier: ModelEntry['tier'],
  installed: boolean,
): ModelEntry => ({ feature, tier, installed, size_mb: 10 });

const statusWith = (semanticInstalled: boolean): ModelStatusResponse => ({
  success: true,
  data: {
    yolo_nano: entry('object_detection', 'nano', false),
    yolo_nano_face: entry('face_detection', 'nano', false),
    siglip2_base_vision: entry(
      'semantic_vision',
      'required',
      semanticInstalled,
    ),
    siglip2_base_text: entry('semantic_text', 'required', semanticInstalled),
    siglip2_base_tokenizer: entry(
      'semantic_text',
      'required',
      semanticInstalled,
    ),
  },
});

const openAvailableTab = async () => {
  const user = userEvent.setup();
  const utils = render(<ModelManager />);
  await user.click(await screen.findByRole('button', { name: /available/i }));
  return { user, ...utils };
};

describe('ModelManager available tab', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    (global as unknown as { EventSource: unknown }).EventSource =
      FakeEventSource;
    mockFetchModelStatus.mockResolvedValue(statusWith(false));
    mockFetchHardwareInfo.mockResolvedValue({
      success: true,
      data: {
        ram_gb: 8,
        gpu_detected: false,
        gpu_names: [],
        apple_silicon: null,
        available_providers: [],
        recommended_tier: 'nano',
      },
    });
    mockSetupModelTier.mockResolvedValue({
      success: true,
      message: 'started',
      task_id: 'task-1',
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('reports a failed download and lets the user retry', async () => {
    const { user, store } = await openAvailableTab();

    const card = (
      await screen.findByRole('heading', { name: /^nano/i })
    ).closest('div.rounded-xl');
    const installButton = () =>
      within(card as HTMLElement).getByRole('button', {
        name: /install/i,
      });

    await user.click(installButton());
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(installButton()).toBeDisabled();

    FakeEventSource.instances[0].emit({
      status: 'error',
      message: 'Download cancelled',
    });

    await waitFor(() => expect(installButton()).toBeEnabled());
    expect(installButton()).toHaveTextContent(/^\s*Install$/);
    expect(store.getState().globalAlert).toMatchObject({
      isOpen: true,
      title: 'Install Failed',
      message: 'Download cancelled',
    });
  });

  it('stops polling model status once Semantic Search is installed', async () => {
    const { user } = await openAvailableTab();

    const card = (
      await screen.findByRole('heading', { name: /^semantic search/i })
    ).closest('div.rounded-xl');
    await user.click(
      within(card as HTMLElement).getByRole('button', { name: /install/i }),
    );
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    mockFetchModelStatus.mockResolvedValue(statusWith(true));
    FakeEventSource.instances[0].emit({ status: 'complete' });

    // The first status poll after completion sees the bundle installed.
    await waitFor(
      () =>
        expect(
          within(card as HTMLElement).getByText('Download complete'),
        ).toBeInTheDocument(),
      { timeout: 5000 },
    );
    await waitFor(
      () => expect(mockFetchModelStatus.mock.calls.length).toBeGreaterThan(1),
      { timeout: 5000 },
    );
    const callsAfterInstall = mockFetchModelStatus.mock.calls.length;

    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(mockFetchModelStatus.mock.calls.length).toBe(callsAfterInstall);
  }, 15000);
});
