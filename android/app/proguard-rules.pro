# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# ── Mold Doctor (1.5.5, R8 켬) ──────────────────────────────────────────
# Capacitor 브리지와 플러그인은 이름·리플렉션으로 찾으므로 통째로 남긴다(라이브러리 규칙에 더해 안전망).
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.plugins.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class io.capawesome.capacitorjs.** { *; }
-keep class com.revenuecat.purchases.capacitor.** { *; }
-keep class com.revenuecat.purchases.hybridcommon.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
# 비정상 종료 보고서에서 줄 번호를 보이게
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod
