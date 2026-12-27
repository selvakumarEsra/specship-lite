// SpecShip-lite CI (REQ-LITE-009). The `nexus` stage resolves every package
// from the curated Nexus alone; a package Nexus does not hold fails here first.
pipeline {
  agent { label 'node24' }
  options { timestamps(); timeout(time: 30, unit: 'MINUTES') }
  environment {
    // Set on the Jenkins folder: the npm group repository on Nexus.
    NEXUS_NPM_REGISTRY = "${env.NEXUS_NPM_REGISTRY}"
  }
  stages {
    stage('nexus: install, type-check, test (Node 24)') {
      steps {
        withCredentials([string(credentialsId: 'nexus-npm-token', variable: 'NEXUS_NPM_TOKEN')]) {
          sh 'scripts/ci/nexus-ci.sh'
        }
      }
    }
    stage('build bundle') {
      steps {
        sh 'npm run build'
      }
    }
  }
  post {
    always { sh 'rm -f .npmrc' }
  }
}
