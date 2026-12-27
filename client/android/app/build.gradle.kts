import java.util.Properties
import java.io.FileInputStream

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// Release 签名：密码在 android/key.properties（已 .gitignore，勿提交/勿外传），
// keystore 在 android/app/tmessage-release.keystore（同样已 .gitignore）。
// 华为 Push Kit 在 AppGallery Connect 里要填的 SHA-256 指纹就是这把钥匙的指纹，
// 换钥匙 = 推送与覆盖安装全部失效，务必备份 keystore + key.properties。
val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("key.properties")
if (keystorePropertiesFile.exists()) {
    keystoreProperties.load(FileInputStream(keystorePropertiesFile))
}

android {
    // 包名固定 com.kai.tmessage（华为 Push Kit 申请用），namespace 与 applicationId 一致
    namespace = "com.kai.tmessage"
    // flutter_local_notifications 23 要求 compileSdk >= 37
    compileSdk = 37
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // flutter_local_notifications 需要 core library desugaring
        isCoreLibraryDesugaringEnabled = true
    }

    defaultConfig {
        applicationId = "com.kai.tmessage"
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        create("release") {
            keyAlias = keystoreProperties["keyAlias"] as String?
            keyPassword = keystoreProperties["keyPassword"] as String?
            storeFile = keystoreProperties["storeFile"]?.let { file(it) }
            storePassword = keystoreProperties["storePassword"] as String?
        }
    }

    buildTypes {
        release {
            // 正式签名，绝不用 debug 签名发布
            signingConfig = signingConfigs.getByName("release")
            // 华为 HMS SDK 的 R8 缺失类忽略规则
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
}

// 华为 AGC 插件：无 plugin marker 构件，用 buildscript classpath + apply 方式。
// 放在文件末尾：放在 android {} 之前会让 Kotlin DSL 的 android 访问器
// 解析到旧 DSL 类型导致脚本编译失败（AGP 9 实测）。
apply(plugin = "com.huawei.agconnect")
