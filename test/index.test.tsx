// @vitest-environment happy-dom

import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { ShaperDashboard, type ShaperDashboardVars } from "../src/index";

type CapturedArgs = Parameters<NonNullable<NonNullable<Window["shaper"]>["dashboard"]>>[0];

describe("ShaperDashboard", () => {
  beforeEach(() => {
    delete window.shaper;
    document.body.innerHTML = "";
  });

  afterEach(() => {
    cleanup();
    delete window.shaper;
    document.body.innerHTML = "";
  });

  it("handles React 19 StrictMode double-mount, destroy, and remount cleanly", async () => {
    const instances: Array<{
      args: CapturedArgs;
      update: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
    }> = [];

    window.shaper = {
      dashboard: vi.fn((args: CapturedArgs) => {
        args.container.classList.add("shaper-scope");
        const update = vi.fn();
        const destroy = vi.fn(() => {
          args.container.classList.remove("shaper-scope");
        });
        instances.push({ args, update, destroy });
        return { update, destroy };
      }),
    };

    const refreshJwt = vi.fn();
    const { unmount } = render(
      <StrictMode>
        <ShaperDashboard
          id="dash-1"
          baseUrl="https://shaper.example.com"
          jwt="initial-token"
          refreshJwt={refreshJwt}
          className="host-container"
        />
      </StrictMode>,
    );

    // StrictMode mounts -> destroys -> remounts
    expect(instances).toHaveLength(2);
    expect(instances[0].destroy).toHaveBeenCalledTimes(1);
    expect(instances[1].destroy).not.toHaveBeenCalled();

    const container = instances[1].args.container;
    expect(container.classList.contains("host-container")).toBe(true);
    expect(container.classList.contains("shaper-scope")).toBe(true);

    // Calling getJwt on the destroyed first instance must not trigger refreshJwt
    let staleResolved = false;
    void instances[0].args.getJwt().then(() => {
      staleResolved = true;
    });
    await Promise.resolve();
    expect(refreshJwt).not.toHaveBeenCalled();
    expect(staleResolved).toBe(false);

    // Active instance receives the pre-fetched initial JWT without calling refreshJwt
    const token = await instances[1].args.getJwt();
    expect(token).toBe("initial-token");
    expect(refreshJwt).not.toHaveBeenCalled();

    // Unmounting cleans up the active instance and removes shaper-scope
    unmount();
    expect(instances[1].destroy).toHaveBeenCalledTimes(1);
    expect(container.classList.contains("shaper-scope")).toBe(false);
  });

  it("requests a refreshed JWT asynchronously when jwt is missing or consumed", async () => {
    let capturedArgs: CapturedArgs | undefined;
    window.shaper = {
      dashboard: vi.fn((args: CapturedArgs) => {
        capturedArgs = args;
        return { update: vi.fn(), destroy: vi.fn() };
      }),
    };

    const refreshJwt = vi.fn();
    const { rerender } = render(
      <StrictMode>
        <ShaperDashboard
          id="dash-2"
          baseUrl="https://shaper.example.com"
          jwt={undefined}
          refreshJwt={refreshJwt}
        />
      </StrictMode>,
    );

    expect(capturedArgs).toBeDefined();
    const pendingToken = capturedArgs!.getJwt();
    expect(refreshJwt).toHaveBeenCalledTimes(1);

    rerender(
      <StrictMode>
        <ShaperDashboard
          id="dash-2"
          baseUrl="https://shaper.example.com"
          jwt="fresh-token-1"
          refreshJwt={refreshJwt}
        />
      </StrictMode>,
    );

    await expect(pendingToken).resolves.toBe("fresh-token-1");

    // Next getJwt call after consuming token triggers refreshJwt again
    const secondPending = capturedArgs!.getJwt();
    expect(refreshJwt).toHaveBeenCalledTimes(2);

    rerender(
      <StrictMode>
        <ShaperDashboard
          id="dash-2"
          baseUrl="https://shaper.example.com"
          jwt="fresh-token-2"
          refreshJwt={refreshJwt}
        />
      </StrictMode>,
    );

    await expect(secondPending).resolves.toBe("fresh-token-2");
  });

  it("propagates vars updates without redundant calls and forwards onVarsChanged", () => {
    let capturedArgs: CapturedArgs | undefined;
    const update = vi.fn();
    window.shaper = {
      dashboard: vi.fn((args: CapturedArgs) => {
        capturedArgs = args;
        return { update, destroy: vi.fn() };
      }),
    };

    const onVarsChanged1 = vi.fn();
    const onVarsChanged2 = vi.fn();

    const { rerender } = render(
      <StrictMode>
        <ShaperDashboard
          id="dash-3"
          baseUrl="https://shaper.example.com"
          jwt="tok"
          refreshJwt={vi.fn()}
          vars={{ region: "eu" }}
          onVarsChanged={onVarsChanged1}
        />
      </StrictMode>,
    );

    expect(capturedArgs?.vars).toEqual({ region: "eu" });
    update.mockClear();

    // Structurally equal vars object should not trigger dashboard.update
    rerender(
      <StrictMode>
        <ShaperDashboard
          id="dash-3"
          baseUrl="https://shaper.example.com"
          jwt="tok"
          refreshJwt={vi.fn()}
          vars={{ region: "eu" }}
          onVarsChanged={onVarsChanged2}
        />
      </StrictMode>,
    );
    expect(update).not.toHaveBeenCalled();

    // Changed vars object triggers dashboard.update
    const nextVars: ShaperDashboardVars = { region: "us", tags: ["a", "b"] };
    rerender(
      <StrictMode>
        <ShaperDashboard
          id="dash-3"
          baseUrl="https://shaper.example.com"
          jwt="tok"
          refreshJwt={vi.fn()}
          vars={nextVars}
          onVarsChanged={onVarsChanged2}
        />
      </StrictMode>,
    );
    expect(update).toHaveBeenCalledWith({ vars: nextVars });

    // Embedded dashboard calling onVarsChanged invokes the latest callback
    capturedArgs!.onVarsChanged?.({ region: "apac" });
    expect(onVarsChanged1).not.toHaveBeenCalled();
    expect(onVarsChanged2).toHaveBeenCalledWith({ region: "apac" });
  });

  it("loads the embed script once (stripping trailing slashes) and handles load/error events", () => {
    const onLoadError = vi.fn();
    const dashboardSpy = vi.fn(() => ({ update: vi.fn(), destroy: vi.fn() }));

    render(
      <StrictMode>
        <ShaperDashboard
          id="dash-4"
          baseUrl="https://shaper.example.com///"
          jwt="tok"
          refreshJwt={vi.fn()}
          onLoadError={onLoadError}
        />
      </StrictMode>,
    );

    const scripts = document.querySelectorAll<HTMLScriptElement>(
      'script[src="https://shaper.example.com/embed/shaper.js"]',
    );
    expect(scripts).toHaveLength(1);
    expect(scripts[0].async).toBe(true);

    // Trigger error event -> invokes onLoadError
    act(() => {
      scripts[0].dispatchEvent(new Event("error"));
    });
    expect(onLoadError).toHaveBeenCalledWith(
      "Failed to load Shaper script from https://shaper.example.com/embed/shaper.js",
    );

    // Simulate script finishing load and exposing window.shaper.dashboard
    window.shaper = { dashboard: dashboardSpy };
    act(() => {
      scripts[0].dispatchEvent(new Event("load"));
    });
    expect(dashboardSpy).toHaveBeenCalled();
  });
});
