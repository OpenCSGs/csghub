<template>
  <div class="min-h-[300px] py-8 md:px-5">
    <div class="flex items-center justify-between">
      <div class="flex items-center flex-wrap gap-4">
        <BranchDropdown @changeBranch="changeBranch"
                        :current-branch="currentBranch" />
        <el-breadcrumb separator="/">
          <el-breadcrumb-item>
            <a @click.prevent="goToFiles">
              {{ namespacePath.split('/')[1] }}
            </a>
          </el-breadcrumb-item>
        </el-breadcrumb>
      </div>
      <CsgButton
        v-if="repoType === 'model'"
        class="btn btn-secondary-gray btn-sm"
        :name="$t('models.versionComparison.compare')"
        svgName="git-compare"
        @click="compareModalVisible = true"
      />
    </div>
    <div class="flex items-center gap-2 my-4">
      <SvgIcon name="commits" />
      {{ t('all.commits') }}
      <div class="flex-1 border-b border-gray-200"></div>
    </div>
    <div class="rounded border border-gray-200 px-4">
      <div v-for="commit in commits"
           :key="commit.id"
           class="py-4 border-b border-gray-200 last-of-type:border-none text-gray-700">
        <div class="mb-2 flex items-center">
          <a @click.prevent="goToCommitDetail(commit.id)" class="truncate cursor-pointer" :title="commit.message">
            {{ commit.message }}
          </a>
          <el-button-group class="ml-2 min-w-[107px]">
            <el-button plain type="default" size="small" class="!cursor-default hover:!text-gray-700 hover:!border-gray-200">
              {{ commit.id.slice(0, 7) }}
            </el-button>
            <el-button type="default" size="small" @click="copyCommitId(commit.id)">
              <SvgIcon name="copy" class="w-3 h-3" />
            </el-button>
          </el-button-group>
        </div>
        <div class="flex items-center text-sm">
          <div class="flex items-center mr-2">
            <el-avatar :icon="UserFilled" :size="24" class="mr-2" />
            <span>{{ commit.author_name }}</span>
          </div>
          <div class="text-gray-500 text-sm">
            {{ format(beiJingTimeParser(commit.committer_date), locale == 'en' ? 'en_US' : 'zh_CN') }}
          </div>
        </div>
      </div>
    </div>
    <CsgPagination :perPage="perPage"
      :currentPage="currentPage"
      @currentChange="loadMoreCommits"
      :total="totalCommits" />
    
    <el-skeleton v-if="loading" class="mt-4" :rows="5" animated />

    <CompareVersionsModal
      v-if="repoType === 'model'"
      v-model:visible="compareModalVisible"
      :namespace="namespacePath.split('/')[0]"
      :name="namespacePath.split('/')[1]"
      :currentBranch="currentBranch"
      :repoType="repoType"
    />
  </div>
</template>

<script setup>
  import { ref, onMounted } from 'vue'
  import { useRouter, useRoute } from 'vue-router'
  import { useI18n } from 'vue-i18n'
  import { format } from 'timeago.js'
  import { UserFilled } from '@element-plus/icons-vue'
  import useFetchApi from '../../packs/useFetchApi'
  import { copyToClipboard } from '../../packs/clipboard'
  import CsgPagination from './CsgPagination.vue'
  import BranchDropdown from './BranchDropdown.vue'
  import CsgButton from './CsgButton.vue'
  import CompareVersionsModal from '../models/CompareVersionsModal.vue'
  import { ElMessage } from 'element-plus'
  import { beiJingTimeParser } from '../../packs/utils'
  import { useRepoTabStore } from '../../stores/RepoTabStore'

  const compareModalVisible = ref(false)
  // import { goToFiles, goToCommitDetail } from '@/packs/fileNavigation'

  const { t } = useI18n()
  const router = useRouter()
  const route = useRoute()
  const commits = ref([])
  const currentPage = ref(1)
  const perPage = ref(10)
  const totalCommits = ref(0)
  const { repoTab, setRepoTab } = useRepoTabStore()
  const loading = ref(true)

  const props = defineProps({
    currentBranch: String,
    namespacePath: String,
    repoType: String
  })

  const currentBranch = ref(props.currentBranch)
  let prefixPath = document.location.pathname.split('/')[1]

  if (prefixPath === 'mcp') {
    prefixPath = 'mcp/servers'
  }

  const copyCommitId = (commitId) => {
    copyToClipboard(commitId)
  }

  const goToFiles = () => {
    // 构建 query 参数
    const query = {
      tab: 'files',
      actionName: 'files'
    }
    
    // 如果有当前分支信息，也添加到 URL 中
    if (currentBranch.value) {
      query.branch = currentBranch.value
    }
    
    // 更新 store
    setRepoTab({
      actionName: 'files',
      lastPath: ''
    })
    
    // 更新 URL
    router.push({
      path: router.currentRoute.value.path,
      query
    })
  }

  const goToCommitDetail = (commitId) => {
    // 构建 query 参数
    const query = {
      tab: 'files',
      actionName: 'commit',
      path: commitId
    }
    
    // 如果有当前分支信息，也添加到 URL 中
    if (currentBranch.value) {
      query.branch = currentBranch.value
    }
    
    // 更新 store
    setRepoTab({
      actionName: 'commit',
      lastPath: commitId
    })
    
    // 更新 URL
    router.push({
      path: router.currentRoute.value.path,
      query
    })
  }

  const changeBranch = (branch) => {
    currentBranch.value = branch
    
    // 构建 query 参数
    const query = {
      tab: 'files',
      actionName: 'commits',
      branch: branch
    }
    
    // 更新 store
    setRepoTab({
      currentBranch: branch
    })
    
    // 更新 URL
    router.push({
      path: router.currentRoute.value.path,
      query
    })
    
    // 重新获取数据
    const params = new URLSearchParams()
    params.append('ref', branch)
    params.append('page', 1)
    fetchCommits(params)
  }

  const fetchCommits = async (params = new URLSearchParams()) => {
    params.append('per', perPage.value)
    const url = `/${props.repoType}s/${props.namespacePath}/commits?${params.toString()}`
    loading.value = true
    const { data, error } = await useFetchApi(url).json()
    loading.value = false
    if (error.value) {
      ElMessage({message: error.value, type: "warning"})
    } else {
      const body = data.value
      commits.value = body.data.commits
      totalCommits.value = body.data.total
    }
  }

  const loadMoreCommits = (page) => {
    currentPage.value = page
    const params = new URLSearchParams()
    params.append('ref', currentBranch.value)
    params.append('page', currentPage.value)
    fetchCommits(params)
  }

  onMounted(() => {
    fetchCommits()
  })
</script>
