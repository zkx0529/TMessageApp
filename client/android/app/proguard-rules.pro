# 华为 HMS Push SDK 引用了华为系统框架类与可选组件（HiAnalytics/BouncyCastle），
# 在非华为设备上不存在，运行时有降级判断；R8 混淆时忽略这些缺失类。
-dontwarn com.huawei.**
-dontwarn org.bouncycastle.**
-keep class com.huawei.hms.** { *; }
-keep class com.huawei.agconnect.** { *; }
