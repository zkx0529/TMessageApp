buildscript {
    repositories {
        google()
        mavenCentral()
        // 华为 AGC 插件仓库
        maven { url = uri("https://developer.huawei.com/repo/") }
    }
    dependencies {
        // AppGallery Connect 插件（读取 android/app/agconnect-services.json）。
        // 必须排除它传递依赖的旧 AGP 4.0.1，否则会遮蔽项目 AGP 9.x，
        // 导致 app/build.gradle.kts 的 android {} 访问器解析到旧 DSL 编译失败。
        classpath("com.huawei.agconnect:agcp:1.9.6.301") {
            exclude(group = "com.android.tools.build", module = "gradle")
        }
    }
}

allprojects {
    repositories {
        google()
        mavenCentral()
        maven { url = uri("https://developer.huawei.com/repo/") }
    }
}

val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir("../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    project.layout.buildDirectory.value(newSubprojectBuildDir)
}
subprojects {
    project.evaluationDependsOn(":app")
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}
