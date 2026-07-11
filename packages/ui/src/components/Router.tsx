import { useTranslation } from "react-i18next";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { useConfig } from "./ConfigProvider";
import { Combobox } from "./ui/combobox";

export function Router() {
  const { t } = useTranslation();
  const { config, setConfig } = useConfig();

  // Handle case where config is null or undefined
  if (!config) {
    return (
      <Card className="flex h-full flex-col rounded-lg border shadow-sm">
        <CardHeader className="border-b p-4">
          <CardTitle className="text-lg">{t("router.title")}</CardTitle>
        </CardHeader>
        <CardContent className="flex-grow flex items-center justify-center p-4">
          <div className="text-gray-500">Loading router configuration...</div>
        </CardContent>
      </Card>
    );
  }

  // Handle case where config.Router is null or undefined
  const routerConfig = config.Router || {
    default: "",
    background: "",
    think: "",
    longContext: "",
    longContextThreshold: 60000,
    webSearch: "",
    image: ""
  };

  const handleRouterChange = (field: string, value: string | number) => {
    // Handle case where config.Router might be null or undefined
    const currentRouter = config.Router || {};
    const newRouter = { ...currentRouter, [field]: value };
    setConfig({ ...config, Router: newRouter });
  };

  const handleForceUseImageAgentChange = (value: boolean) => {
    setConfig({ ...config, forceUseImageAgent: value });
  };

  const smartRouterConfig = config.SmartRouter || {
    enabled: false,
    defaultPolicy: "balanced",
    policies: {}
  };
  const smartPolicyName = smartRouterConfig.defaultPolicy || "balanced";
  const smartPolicy = smartRouterConfig.policies?.[smartPolicyName] || {};
  const smartModels = smartPolicy.models || {};

  const handleSmartRouterEnabledChange = (value: boolean) => {
    const currentSmartRouter = config.SmartRouter || {};
    const policyName = currentSmartRouter.defaultPolicy || "balanced";
    const policies = currentSmartRouter.policies || {};
    setConfig({
      ...config,
      Router: {
        ...(config.Router || {}),
        default: value ? `smart-coding-${policyName}` : (config.Router?.default || "")
      },
      SmartRouter: {
        ...currentSmartRouter,
        enabled: value,
        defaultPolicy: policyName,
        policies: {
          ...policies,
          [policyName]: policies[policyName] || { models: {} }
        }
      }
    });
  };

  const handleSmartPolicyNameChange = (value: string) => {
    const policyName = value.trim() || "balanced";
    const currentSmartRouter = config.SmartRouter || {};
    const policies = currentSmartRouter.policies || {};
    setConfig({
      ...config,
      Router: {
        ...(config.Router || {}),
        default: currentSmartRouter.enabled === false ? (config.Router?.default || "") : `smart-coding-${policyName}`
      },
      SmartRouter: {
        ...currentSmartRouter,
        defaultPolicy: policyName,
        policies: {
          ...policies,
          [policyName]: policies[policyName] || { models: {} }
        }
      }
    });
  };

  const handleSmartModelChange = (
    tier: "premium" | "task" | "vision" | "conversation",
    value: string
  ) => {
    const currentSmartRouter = config.SmartRouter || {};
    const policyName = currentSmartRouter.defaultPolicy || "balanced";
    const policies = currentSmartRouter.policies || {};
    const currentPolicy = policies[policyName] || {};
    setConfig({
      ...config,
      SmartRouter: {
        ...currentSmartRouter,
        enabled: currentSmartRouter.enabled ?? true,
        defaultPolicy: policyName,
        policies: {
          ...policies,
          [policyName]: {
            ...currentPolicy,
            models: {
              ...(currentPolicy.models || {}),
              [tier]: value
            }
          }
        }
      }
    });
  };

  // Handle case where config.Providers might be null or undefined
  const providers = Array.isArray(config.Providers) ? config.Providers : [];
  
  const realModelOptions = providers.flatMap((provider) => {
    // Handle case where individual provider might be null or undefined
    if (!provider) return [];
    
    // Handle case where provider.models might be null or undefined
    const models = Array.isArray(provider.models) ? provider.models : [];
    
    // Handle case where provider.name might be null or undefined
    const providerName = provider.name || "Unknown Provider";
    
    return models.map((model) => ({
      value: `${providerName},${model || "Unknown Model"}`,
      label: `${providerName}, ${model || "Unknown Model"}`,
    }));
  });
  const modelOptions = [
    { value: "smart-coding-balanced", label: "smart-coding-balanced" },
    { value: "smart-coding-cheap", label: "smart-coding-cheap" },
    { value: "smart-coding-premium", label: "smart-coding-premium" },
    ...realModelOptions
  ];

  return (
    <Card className="flex h-full flex-col rounded-lg border shadow-sm">
      <CardHeader className="border-b p-4">
        <CardTitle className="text-lg">{t("router.title")}</CardTitle>
      </CardHeader>
      <CardContent className="flex-grow space-y-5 overflow-y-auto p-4">
        <div className="space-y-2">
          <Label>{t("router.default")}</Label>
          <Combobox
            options={modelOptions}
            value={routerConfig.default || ""}
            onChange={(value) => handleRouterChange("default", value)}
            placeholder={t("router.selectModel")}
            searchPlaceholder={t("router.searchModel")}
            emptyPlaceholder={t("router.noModelFound")}
          />
        </div>
        <div className="space-y-3 border-t pt-4">
          <div className="flex items-center gap-4">
            <div className="w-48">
              <Label htmlFor="smartRouterEnabled">Smart Routing</Label>
              <select
                id="smartRouterEnabled"
                value={smartRouterConfig.enabled ? "true" : "false"}
                onChange={(e) => handleSmartRouterEnabledChange(e.target.value === "true")}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <option value="false">{t("common.no")}</option>
                <option value="true">{t("common.yes")}</option>
              </select>
            </div>
            <div className="flex-1">
              <Label htmlFor="smartPolicy">Policy</Label>
              <Input
                id="smartPolicy"
                value={smartPolicyName}
                onChange={(e) => handleSmartPolicyNameChange(e.target.value)}
                placeholder="balanced"
              />
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-4">
            <div className="space-y-2">
              <Label>Premium</Label>
              <Combobox
                options={realModelOptions}
                value={smartModels.premium || ""}
                onChange={(value) => handleSmartModelChange("premium", value)}
                placeholder={t("router.selectModel")}
                searchPlaceholder={t("router.searchModel")}
                emptyPlaceholder={t("router.noModelFound")}
              />
            </div>
            <div className="space-y-2">
              <Label>Task</Label>
              <Combobox
                options={realModelOptions}
                value={smartModels.task || smartModels.execution || ""}
                onChange={(value) => handleSmartModelChange("task", value)}
                placeholder={t("router.selectModel")}
                searchPlaceholder={t("router.searchModel")}
                emptyPlaceholder={t("router.noModelFound")}
              />
            </div>
            <div className="space-y-2">
              <Label>Vision</Label>
              <Combobox
                options={realModelOptions}
                value={smartModels.vision || ""}
                onChange={(value) => handleSmartModelChange("vision", value)}
                placeholder={t("router.selectModel")}
                searchPlaceholder={t("router.searchModel")}
                emptyPlaceholder={t("router.noModelFound")}
              />
            </div>
            <div className="space-y-2">
              <Label>Conversation</Label>
              <Combobox
                options={realModelOptions}
                value={smartModels.conversation || smartModels.cheap || ""}
                onChange={(value) => handleSmartModelChange("conversation", value)}
                placeholder={t("router.selectModel")}
                searchPlaceholder={t("router.searchModel")}
                emptyPlaceholder={t("router.noModelFound")}
              />
            </div>
          </div>
        </div>
        <div className="space-y-2">
          <Label>{t("router.background")}</Label>
          <Combobox
            options={modelOptions}
            value={routerConfig.background || ""}
            onChange={(value) => handleRouterChange("background", value)}
            placeholder={t("router.selectModel")}
            searchPlaceholder={t("router.searchModel")}
            emptyPlaceholder={t("router.noModelFound")}
          />
        </div>
        <div className="space-y-2">
          <Label>{t("router.think")}</Label>
          <Combobox
            options={modelOptions}
            value={routerConfig.think || ""}
            onChange={(value) => handleRouterChange("think", value)}
            placeholder={t("router.selectModel")}
            searchPlaceholder={t("router.searchModel")}
            emptyPlaceholder={t("router.noModelFound")}
          />
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-4">
            <div className="flex-1">
              <Label>{t("router.longContext")}</Label>
              <Combobox
                options={modelOptions}
                value={routerConfig.longContext || ""}
                onChange={(value) => handleRouterChange("longContext", value)}
                placeholder={t("router.selectModel")}
                searchPlaceholder={t("router.searchModel")}
                emptyPlaceholder={t("router.noModelFound")}
              />
            </div>
            <div className="w-48">
              <Label>{t("router.longContextThreshold")}</Label>
              <Input
                type="number"
                value={routerConfig.longContextThreshold || 60000}
                onChange={(e) => handleRouterChange("longContextThreshold", parseInt(e.target.value) || 60000)}
                placeholder="60000"
              />
            </div>
          </div>
        </div>
        <div className="space-y-2">
          <Label>{t("router.webSearch")}</Label>
          <Combobox
            options={modelOptions}
            value={routerConfig.webSearch || ""}
            onChange={(value) => handleRouterChange("webSearch", value)}
            placeholder={t("router.selectModel")}
            searchPlaceholder={t("router.searchModel")}
            emptyPlaceholder={t("router.noModelFound")}
          />
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-4">
            <div className="flex-1">
              <Label>{t("router.image")} (beta)</Label>
              <Combobox
                options={modelOptions}
                value={routerConfig.image || ""}
                onChange={(value) => handleRouterChange("image", value)}
                placeholder={t("router.selectModel")}
                searchPlaceholder={t("router.searchModel")}
                emptyPlaceholder={t("router.noModelFound")}
              />
            </div>
            <div className="w-48">
              <Label htmlFor="forceUseImageAgent">{t("router.forceUseImageAgent")}</Label>
              <select
                id="forceUseImageAgent"
                value={config.forceUseImageAgent ? "true" : "false"}
                onChange={(e) => handleForceUseImageAgentChange(e.target.value === "true")}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <option value="false">{t("common.no")}</option>
                <option value="true">{t("common.yes")}</option>
              </select>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
