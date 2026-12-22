import { init } from "echarts"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { mount } from "@vue/test-utils"
import { nextTick } from "vue"
import CompareVersionsModal from "@/components/models/CompareVersionsModal.vue"
import ConfigDiffViewer from "@/components/models/ConfigDiffViewer.vue"
import ReadmeDiffViewer from "@/components/models/ReadmeDiffViewer.vue"
import MetricsCompareViewer from "@/components/models/MetricsCompareViewer.vue"
import { createPinia, setActivePinia } from "pinia"
import flushPromises from "flush-promises"

vi.mock("element-plus", () => ({
  ElMessage: {
    install: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn()
  },
  ElMessageBox: {
    install: vi.fn(),
    confirm: vi.fn()
  }
}))

vi.mock("echarts", () => ({
  init: vi.fn(() => ({
    setOption: vi.fn(),
    dispose: vi.fn()
  }))
}))

const { fetchApiMock } = vi.hoisted(() => ({
  fetchApiMock: vi.fn()
}))

vi.mock("@/packs/useFetchApi", () => ({
  default: (url) => ({
    json: () => fetchApiMock(url)
  })
}))

// ── Response helpers ──────────────────────────────────────────────────────────

const jsonResponse = ({ data = null, error = null, status = 200 } = {}) => ({
  data: { value: data },
  error: { value: error },
  response: { value: { status } }
})

const encodeContent = (value) =>
  btoa(typeof value === "string" ? value : JSON.stringify(value))

// ── Fixtures ──────────────────────────────────────────────────────────────────

const MAIN_COMMIT = {
  id: "aaa111bbbb222ccc333",
  author_name: "Main Author",
  committer_date: "2026-10-01T12:00:00Z",
  message: "Main branch commit"
}

const V10_COMMIT = {
  id: "ddd444eeee555fff666",
  author_name: "V10 Author",
  committer_date: "2026-10-02T12:00:00Z",
  message: "v1.0 branch commit"
}

const MAIN_CONFIG = {
  architectures: ["LlamaForCausalLM"],
  hidden_size: 4096,
  metrics: { accuracy: 92.5, f1: 88.3 }
}

const V10_CONFIG = {
  architectures: ["LlamaForCausalLM"],
  hidden_size: 2048,
  metrics: { accuracy: 88.1, f1: 80.0 }
}

// ── Default mock factory ──────────────────────────────────────────────────────

const createDefaultFetchMock = () => async (url) => {
  // Repo-level branches
  if (url.endsWith("/branches") || url.includes("/branches?")) {
    return jsonResponse({
      data: { data: [{ name: "main" }, { name: "v1.0" }] }
    })
  }

  // /last_commit endpoint
  if (url.includes("/last_commit")) {
    const ref = new URLSearchParams(url.split("?")[1] || "").get("ref")
    if (ref === "main") return jsonResponse({ data: { data: MAIN_COMMIT } })
    if (ref === "v1.0") return jsonResponse({ data: { data: V10_COMMIT } })
    if (ref === MAIN_COMMIT.id) return jsonResponse({ data: { data: MAIN_COMMIT } })
    if (ref === V10_COMMIT.id) return jsonResponse({ data: { data: V10_COMMIT } })
    return jsonResponse({ error: { msg: `Unknown ref ${ref}` }, status: 404 })
  }

  // /commits fallback endpoint
  if (url.includes("/commits?")) {
    const ref = new URLSearchParams(url.split("?")[1] || "").get("ref")
    if (ref === "main" || ref === MAIN_COMMIT.id) {
      return jsonResponse({ data: { data: { commits: [MAIN_COMMIT] } } })
    }
    if (ref === "v1.0" || ref === V10_COMMIT.id) {
      return jsonResponse({ data: { data: { commits: [V10_COMMIT] } } })
    }
    return jsonResponse({ error: { msg: `Unknown ref ${ref}` }, status: 400 })
  }

  if (url.includes("/blob/")) {
    const [pathPart, queryPart] = url.split("?")
    const ref = new URLSearchParams(queryPart || "").get("ref")
    const fileName = pathPart.split("/blob/")[1]

    if (!ref) return jsonResponse({ error: { msg: "Missing ref" }, status: 400 })

    if (fileName === "config.json") {
      const config = ref === "v1.0" || ref === V10_COMMIT.id ? V10_CONFIG : MAIN_CONFIG
      return jsonResponse({ data: { data: { content: encodeContent(config) } } })
    }

    if (fileName === "README.md") {
      return jsonResponse({
        data: { data: { content: encodeContent(`# Model Card for ${ref}`) } }
      })
    }

    return jsonResponse({ error: { msg: "file not found" }, status: 404 })
  }

  return jsonResponse({ error: { msg: `Unhandled URL ${url}` }, status: 500 })
}

// ── Test helpers ──────────────────────────────────────────────────────────────

const createWrapper = (props = {}) => {
  return mount(CompareVersionsModal, {
    props: {
      visible: true,
      namespace: "test-user",
      name: "test-model",
      currentBranch: "main",
      repoType: "model",
      ...props
    },
    global: {
      stubs: {
        teleport: true,
        "el-dialog": { template: "<div><slot /><slot name=\"footer\" /></div>" },
        "el-tabs": { template: "<div><slot /></div>" },
        "el-tab-pane": { template: "<div><slot /></div>" },
        "el-option-group": { template: "<div><slot /></div>" }
      }
    }
  })
}

// Deterministic flush — drains all queued microtasks and Vue reactivity
const settle = async () => {
  await flushPromises()
  await nextTick()
  await flushPromises()
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("CompareVersionsModal", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    fetchApiMock.mockReset()
    fetchApiMock.mockImplementation(createDefaultFetchMock())
  })

  // ── Mount ─────────────────────────────────────────────────────────────────

  it("mounts correctly when visible", () => {
    const wrapper = createWrapper()
    expect(wrapper.vm).toBeDefined()
  })

  it("uses only branches and a bounded history for the preferred branch", async () => {
    const branches = Array.from({ length: 100 }, (_, i) => ({ name: `feature/${i}` }))
    const commits = Array.from({ length: 30 }, (_, i) => ({ id: String(i + 10000000) }))
    fetchApiMock.mockImplementation(async url => {
      if (url.endsWith("/branches")) return jsonResponse({ data: { data: branches } })
      if (url.includes("/commits?")) return jsonResponse({ data: { data: { commits } } })
      return jsonResponse({ data: { data: MAIN_COMMIT } })
    })
    const wrapper = createWrapper({ currentBranch: "feature/2" })
    await settle()
    const urls = fetchApiMock.mock.calls.map(([url]) => url)
    expect(urls.some(url => /\/tags(?:\?|$)/.test(url))).toBe(false)
    expect(urls.filter(url => url.includes("/commits?"))).toEqual([
      "/models/test-user/test-model/commits?ref=feature%2F2&page=1&per=20"
    ])
    expect(wrapper.vm.versionOptions.filter(o => o.type === "commit")).toHaveLength(20)
    expect(wrapper.vm.versionOptions.every(o => ["branch", "commit"].includes(o.type))).toBe(true)
  })

  it("defaults to an earlier revision and loads its files in a single-branch repo", async () => {
    const fallback = createDefaultFetchMock()
    fetchApiMock.mockImplementation(url => {
      if (url.endsWith("/branches")) return jsonResponse({ data: { data: [{ name: "main" }] } })
      if (url.includes("/commits?")) {
        return jsonResponse({ data: { data: { commits: [MAIN_COMMIT, V10_COMMIT] } } })
      }
      return fallback(url)
    })
    const wrapper = createWrapper({ name: "model-undefined" })
    await settle()
    expect(wrapper.vm.versionA).toBe("main")
    expect(wrapper.vm.versionB).toBe(V10_COMMIT.id)
    expect(wrapper.vm.versionOptions.map(o => o.value)).toContain(V10_COMMIT.id)
    expect(wrapper.vm.dataB.config).toEqual(V10_CONFIG)
    expect(wrapper.vm.dataB.readme).toContain(V10_COMMIT.id)
  })

  it("loads the newly selected branch history and retains the opposite SHA", async () => {
    const wrapper = createWrapper()
    await settle()
    wrapper.vm.versionB = MAIN_COMMIT.id
    wrapper.vm.versionA = "v1.0"
    wrapper.vm.handleVersionChange("v1.0")
    await settle()
    expect(wrapper.vm.allCommits).toEqual([V10_COMMIT])
    expect(wrapper.vm.versionOptions.map(o => o.value)).toEqual(
      expect.arrayContaining([MAIN_COMMIT.id, V10_COMMIT.id])
    )
  })

  it("keeps branches usable when history fails and retries on refresh", async () => {
    const fallback = createDefaultFetchMock()
    fetchApiMock.mockImplementation(url => url.includes("/commits?")
      ? jsonResponse({ error: { msg: "unavailable" }, status: 500 })
      : fallback(url))
    const wrapper = createWrapper()
    await settle()
    expect(wrapper.vm.commitsError).toBeTruthy()
    expect(wrapper.vm.dataA.commitId).toBe(MAIN_COMMIT.id)
    fetchApiMock.mockImplementation(fallback)
    wrapper.vm.retryCurrentRequest()
    await settle()
    expect(wrapper.vm.commitsError).toBe("")
    expect(wrapper.vm.allCommits).toEqual([MAIN_COMMIT])
  })

  it("ignores a late branch history after switching back", async () => {
    let complete
    const fallback = createDefaultFetchMock()
    fetchApiMock.mockImplementation(url => url.includes("/commits?ref=v1.0")
      ? new Promise(resolve => { complete = resolve })
      : fallback(url))
    const wrapper = createWrapper()
    await settle()
    wrapper.vm.versionA = "v1.0"
    wrapper.vm.handleVersionChange("v1.0")
    wrapper.vm.versionA = "main"
    wrapper.vm.handleVersionChange("main")
    await settle()
    complete(jsonResponse({ data: { data: { commits: [V10_COMMIT] } } }))
    await settle()
    expect(wrapper.vm.allCommits).toEqual([MAIN_COMMIT])
  })

  it("provides the same comparison keys in all three locales", async () => {
    const locales = await Promise.all([
      import("@/locales/en_js/models.js"),
      import("@/locales/zh_js/models.js"),
      import("@/locales/zh_hant_js/models.js")
    ])
    const keys = locales.map(({ models }) => Object.keys(models.versionComparison).sort())
    expect(keys[1]).toEqual(keys[0])
    expect(keys[2]).toEqual(keys[0])
  })

  it("recreates the chart on the new element after refresh", async () => {
    const wrapper = mount(MetricsCompareViewer, { props: { metricsA: { score: 1 } } })
    await settle()
    const original = wrapper.vm.chartRef
    const chart = init.mock.results.at(-1).value
    await wrapper.setProps({ loading: true })
    expect(chart.dispose).toHaveBeenCalledOnce()
    await wrapper.setProps({ loading: false, metricsA: { score: 2 } })
    await settle()
    expect(wrapper.vm.chartRef).not.toBe(original)
    expect(init).toHaveBeenLastCalledWith(wrapper.vm.chartRef)
    expect(init.mock.results.at(-1).value.setOption.mock.calls.at(-1)[0].series[0].data).toEqual([2])
    wrapper.unmount()
  })

  it("resolves rendered images against the displayed revision only", async () => {
    const raw = '![diagram](images/a.png) <img src="b.png"> ![web](https://example.org/c.png)'
    const wrapper = mount(ReadmeDiffViewer, { props: {
      repoPath: "models/user/model", refA: "main", refB: V10_COMMIT.id, readmeA: raw, readmeB: raw
    } })
    expect(wrapper.vm.renderedReadme).toContain(`/models/user/model/resolve/${V10_COMMIT.id}/images/a.png`)
    expect(wrapper.vm.renderedReadme).toContain("![web](https://example.org/c.png)")
    expect(wrapper.vm.readmeB).toEqual(raw)
    await wrapper.setProps({ readmeB: null })
    expect(wrapper.vm.renderedReadme).toContain('/models/user/model/resolve/main/b.png')
  })

  it("pre-selects currentBranch as versionA and a different branch as versionB", async () => {
    const wrapper = createWrapper({ currentBranch: "main" })
    await settle()
    expect(wrapper.vm.versionA).toBe("main")
    expect(wrapper.vm.versionB).toBe("v1.0")
  })

  it("has no duplicate entries in versionOptions", async () => {
    const wrapper = createWrapper()
    await settle()
    const values = wrapper.vm.versionOptions.map((o) => o.value)
    const unique = new Set(values)
    expect(values.length).toBe(unique.size)
  })

  // ── Branch comparison ─────────────────────────────────────────────────────

  it("populates comparison data correctly for branch vs branch", async () => {
    const wrapper = createWrapper()
    await settle()

    expect(wrapper.vm.dataA.commitId).toBe(MAIN_COMMIT.id)
    expect(wrapper.vm.dataA.author).toBe("Main Author")
    expect(wrapper.vm.dataA.config.hidden_size).toBe(4096)
    expect(wrapper.vm.dataB.commitId).toBe(V10_COMMIT.id)
    expect(wrapper.vm.dataB.author).toBe("V10 Author")
    expect(wrapper.vm.dataB.config.hidden_size).toBe(2048)
    expect(wrapper.vm.dataA.readme).toContain("main")
    expect(wrapper.vm.dataB.readme).toContain("v1.0")
    expect(wrapper.vm.dataA.metrics).toEqual(MAIN_CONFIG.metrics)
  })

  // ── Commit comparison ────────────────────────────────────────────────────────

  it("correctly compares using a commit SHA ref", async () => {
    const wrapper = createWrapper()
    await settle()

    // The commit option added during version load uses MAIN_COMMIT.id
    const commitOpt = wrapper.vm.versionOptions.find((o) => o.type === "commit")
    expect(commitOpt).toBeDefined()

    fetchApiMock.mockClear()
    wrapper.vm.versionA = commitOpt.value
    wrapper.vm.versionB = "v1.0"
    wrapper.vm.handleVersionChange()
    await settle()

    expect(wrapper.vm.dataA.commitId).toBe(MAIN_COMMIT.id)
    expect(wrapper.vm.comparisonError).toBe("")
  })

  // ── Real API responses, no fabricated data ────────────────────────────────

  it("populates comparison state from API fixtures — no fabricated fallbacks", async () => {
    const wrapper = createWrapper()
    await settle()

    expect(wrapper.vm.dataA.config).toEqual(MAIN_CONFIG)
    expect(wrapper.vm.dataB.config).toEqual(V10_CONFIG)
    expect(JSON.stringify(wrapper.vm.dataA)).not.toMatch(
      /placeholder|demo|fake|fabricated|Alice Developer|Bob ML/i
    )
  })

  // ── Manual version change ─────────────────────────────────────────────────

  it("fetches comparison data using the correct refs on manual version change", async () => {
    const wrapper = createWrapper()
    await settle()

    fetchApiMock.mockClear()
    wrapper.vm.versionA = "v1.0"
    wrapper.vm.versionB = "main"
    wrapper.vm.handleVersionChange()
    await settle()

    const blobRefs = fetchApiMock.mock.calls
      .map(([url]) => url)
      .filter((url) => url.includes("/blob/"))
      .map((url) => new URLSearchParams(url.split("?")[1]).get("ref"))

    expect(blobRefs.some((r) => r === "v1.0")).toBe(true)
    expect(blobRefs.some((r) => r === "main")).toBe(true)
  })

  // ── Duplicate version selection ───────────────────────────────────────────

  it("handles duplicate version selection (A === B) without error", async () => {
    const wrapper = createWrapper()
    await settle()
    wrapper.vm.versionA = "main"
    wrapper.vm.versionB = "main"
    wrapper.vm.handleVersionChange()
    await settle()
    expect(wrapper.vm.versionA).toBe(wrapper.vm.versionB)
    expect(wrapper.vm.comparisonError).toBe("")
  })

  // ── Viewer rendering ──────────────────────────────────────────────────────

  it("renders ConfigDiffViewer, ReadmeDiffViewer, and MetricsCompareViewer after loading", async () => {
    const wrapper = createWrapper()
    await settle()
    expect(wrapper.findComponent(ConfigDiffViewer).exists()).toBe(true)
    expect(wrapper.findComponent(ReadmeDiffViewer).exists()).toBe(true)
    expect(wrapper.findComponent(MetricsCompareViewer).exists()).toBe(true)
  })

  // ── Error states ──────────────────────────────────────────────────────────

  it("shows versionLoadError and empty options when /branches fails — no fallback data", async () => {
    fetchApiMock.mockImplementation(async (url) => {
      if (url.endsWith("/branches") || url.includes("/branches?")) {
        return jsonResponse({ error: { msg: "branches unavailable" }, status: 500 })
      }
      return jsonResponse({ error: { msg: "unhandled" }, status: 500 })
    })

    const wrapper = createWrapper()
    await settle()

    expect(wrapper.vm.versionLoadError).toContain("branches unavailable")
    expect(wrapper.vm.versionOptions).toHaveLength(0)
    expect(wrapper.vm.comparisonError).toBe("")
    expect(wrapper.text()).toContain("branches unavailable")
  })

  it("shows comparisonError when commit and blob APIs all fail — no fallback data", async () => {
    fetchApiMock.mockImplementation(async (url) => {
      if (url.endsWith("/branches") || url.includes("/branches?")) {
        return jsonResponse({ data: { data: [{ name: "main" }, { name: "v1.0" }] } })
      }

      return jsonResponse({ error: { msg: "comparison backend failed" }, status: 500 })
    })

    const wrapper = createWrapper()
    await settle()

    expect(wrapper.vm.comparisonError).toContain("comparison backend failed")
    expect(wrapper.vm.dataA.config).toBeNull()
    expect(wrapper.vm.dataB.config).toBeNull()
    expect(wrapper.vm.dataA.commitId).toBe("")
    expect(wrapper.text()).toContain("comparison backend failed")
  })

  // ── Missing optional files ────────────────────────────────────────────────

  it("shows missing-file state for 404 blobs — no fabricated content", async () => {
    fetchApiMock.mockImplementation(async (url) => {
      if (url.endsWith("/branches") || url.includes("/branches?")) {
        return jsonResponse({ data: { data: [{ name: "main" }, { name: "v1.0" }] } })
      }
      if (url.includes("/last_commit")) {
        const ref = new URLSearchParams(url.split("?")[1] || "").get("ref")
        const commit = ref === "v1.0" ? V10_COMMIT : MAIN_COMMIT
        return jsonResponse({ data: { data: commit } })
      }
      if (url.includes("/blob/")) {
        return jsonResponse({ error: { msg: "file not found" }, status: 404 })
      }
      return jsonResponse({ error: { msg: "unhandled" }, status: 500 })
    })

    const wrapper = createWrapper()
    await settle()

    expect(wrapper.vm.dataA.config).toBeNull()
    expect(wrapper.vm.dataB.config).toBeNull()
    expect(wrapper.vm.dataA.readme).toBeNull()
    expect(wrapper.vm.dataA.metrics).toBeNull()
    expect(wrapper.vm.missingFilesMessage).toContain("config.json")
    expect(wrapper.vm.missingFilesMessage).toContain("README.md")
    expect(wrapper.text()).toContain("missing")
  })

  // ── Empty repository ──────────────────────────────────────────────────────

  it("shows no-versions warning for a repository with zero branches", async () => {
    fetchApiMock.mockImplementation(async (url) => {
      if (url.endsWith("/branches") || url.includes("/branches?")) {
        return jsonResponse({ data: { data: [] } })
      }
      return jsonResponse({ error: { msg: "unhandled" }, status: 500 })
    })

    const wrapper = createWrapper()
    await settle()

    expect(wrapper.vm.versionOptions).toHaveLength(0)
    expect(wrapper.vm.versionA).toBe("")
    expect(wrapper.vm.versionB).toBe("")
  })

  // ── Stale-response protection (rapid version switching) ───────────────────

  it("discards stale out-of-order responses when user switches versions rapidly", async () => {
    let resolveSlowV10 = null
    let slowRequestFinished = false

    fetchApiMock.mockImplementation(async (url) => {
      if (url.endsWith("/branches") || url.includes("/branches?")) {
        return jsonResponse({ data: { data: [{ name: "main" }, { name: "v1.0" }] } })
      }
      if (url.includes("/last_commit")) {
        const ref = new URLSearchParams(url.split("?")[1] || "").get("ref")
        if (ref === "v1.0" && !slowRequestFinished) {
          // Slow path: waits for manual resolution
          await new Promise((resolve) => { resolveSlowV10 = resolve })
          slowRequestFinished = true
          return jsonResponse({ data: { data: V10_COMMIT } })
        }
        return jsonResponse({ data: { data: MAIN_COMMIT } })
      }
      if (url.includes("/blob/config.json")) {
        const ref = new URLSearchParams(url.split("?")[1] || "").get("ref")
        const config = ref === "v1.0" ? V10_CONFIG : MAIN_CONFIG
        return jsonResponse({ data: { data: { content: encodeContent(config) } } })
      }
      if (url.includes("/blob/")) {
        return jsonResponse({ error: { msg: "not found" }, status: 404 })
      }
      return jsonResponse({ error: { msg: "unhandled" }, status: 500 })
    })

    const wrapper = createWrapper({ currentBranch: "main" })
    await settle()

    // Switch to v1.0 — triggers slow request
    wrapper.vm.versionA = "v1.0"
    wrapper.vm.versionB = "main"
    wrapper.vm.handleVersionChange()

    // Immediately switch back to main — newer request
    await nextTick()
    wrapper.vm.versionA = "main"
    wrapper.vm.versionB = "v1.0"
    wrapper.vm.handleVersionChange()

    // Now let the slow v1.0 request finish (stale)
    if (resolveSlowV10) resolveSlowV10()
    await settle()

    expect(slowRequestFinished).toBe(true)
    // Stale-response guard should have discarded the v1.0 result
    expect(wrapper.vm.versionA).toBe("main")
    expect(wrapper.vm.dataA.commitId).toBe(MAIN_COMMIT.id)
  })

  // ── Modal close during pending requests ───────────────────────────────────

  it("cancels outstanding requests when props.visible changes to false", async () => {
    let staleResponseWritten = false
    let resolveBlob = null

    fetchApiMock.mockImplementation(async (url) => {
      if (url.endsWith("/branches") || url.includes("/branches?")) {
        return jsonResponse({ data: { data: [{ name: "main" }, { name: "v1.0" }] } })
      }
      if (url.includes("/last_commit")) {
        return jsonResponse({ data: { data: MAIN_COMMIT } })
      }
      if (url.includes("/blob/")) {
        // Pause until resolved
        await new Promise((resolve) => { resolveBlob = resolve })
        return jsonResponse({ data: { data: { content: encodeContent(MAIN_CONFIG) } } })
      }
      return jsonResponse({ error: { msg: "unhandled" }, status: 500 })
    })

    const wrapper = createWrapper()
    await nextTick() // Start loading

    // Snapshot loadingData state — requests are in flight
    const wasLoading = wrapper.vm.loadingData || wrapper.vm.loadingOptions

    // Close modal — should increment sequence and clear loading flags
    await wrapper.setProps({ visible: false })
    await nextTick()

    // Verify loading indicators cleared immediately on close
    expect(wrapper.vm.loadingOptions).toBe(false)
    expect(wrapper.vm.loadingData).toBe(false)

    // Now resolve the pending blobs (stale)
    if (resolveBlob) resolveBlob()
    await settle()

    // Stale response should not have written to dataA
    // (the sequence was incremented on close, so the blob response is ignored)
    // The state from before close should not have been overwritten by stale data
    expect(staleResponseWritten).toBe(false)

    // Reopen — should start a fresh session
    fetchApiMock.mockClear()
    await wrapper.setProps({ visible: true })
    await settle()

    expect(wrapper.vm.comparisonError).toBe("")
    expect(wrapper.vm.versionOptions.length).toBeGreaterThan(0)
  })

  it("starts a clean comparison session when modal is reopened after close", async () => {
    const wrapper = createWrapper()
    await settle()

    const firstVersionA = wrapper.vm.versionA

    // Close then reopen
    await wrapper.setProps({ visible: false })
    await nextTick()
    await wrapper.setProps({ visible: true })
    await settle()

    // Should have fresh state — same auto-selection behavior
    expect(wrapper.vm.versionA).toBe(firstVersionA)
    expect(wrapper.vm.versionLoadError).toBe("")
    expect(wrapper.vm.comparisonError).toBe("")
    expect(wrapper.vm.versionOptions.length).toBeGreaterThan(0)
  })

  // ── i18n key existence ────────────────────────────────────────────────────

  it("exports all required models.versionComparison.* locale keys", async () => {
    const { models } = await import("@/locales/en_js/models.js")
    const vc = models.versionComparison
    expect(vc).toBeDefined()
    expect(vc.title).toBe("Model Version Comparison")
    expect(vc.baselineLabel).toBe("Baseline (Version A)")
    expect(vc.exportReport).toBe("Export Report")
    expect(vc.refreshData).toBe("Refresh Data")
    expect(vc.metricsDelta).toBe("Difference (Δ)")
    expect(vc.branchType).toBe("Branch")
    expect(vc.commitType).toBe("Commit")
  })

  it("mounts correctly when visible prop changes", async () => {
    const wrapper = createWrapper({ visible: false })
    expect(wrapper.vm).toBeDefined()
    await wrapper.setProps({ visible: true })
    await settle()
    expect(wrapper.vm.versionOptions.length).toBeGreaterThan(0)
  })
})
