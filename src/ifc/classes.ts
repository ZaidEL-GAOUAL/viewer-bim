// Les classes IFC que la lecture des données reconnaît, relevées dans les schémas publics IFC2X3, IFC4 et IFC4X3. Un fichier IFC
// écrit les noms en capitales (IFCWALLSTANDARDCASE) : la table rend l'orthographe officielle. Les classes de géométrie n'y sont
// pas : elles sont sautées sans être lues.
//
// « Wall:8 » : le type prédéfini est l'attribut de rang 8 (à partir de 0) ; « * » : sauf en IFC2X3, où il n'existe pas.

const ELEMENTS = `
  Actuator:8 AirTerminal:8 AirTerminalBox:8 AirToAirHeatRecovery:8 Alarm:8 AudioVisualAppliance:8 Beam:8* BeamStandardCase:8 Bearing:8 Boiler:8 Borehole
  BuildingElementPart:8* BuildingElementProxy:8* BuiltElement Burner:8 CableCarrierFitting:8 CableCarrierSegment:8 CableFitting:8 CableSegment:8
  CaissonFoundation:8 Chiller:8 Chimney:8 CivilElement Coil:8 Column:8* ColumnStandardCase:8 CommunicationsAppliance:8 Compressor:8 Condenser:8
  Controller:8 ConveyorSegment:8 CooledBeam:8 CoolingTower:8 Course:8 Covering:8 CurtainWall:8* Damper:8 DeepFoundation DiscreteAccessory:8*
  DistributionBoard:8 DistributionChamberElement:8* DistributionControlElement DistributionElement DistributionFlowElement Door:10* DoorStandardCase:10
  DuctFitting:8 DuctSegment:8 DuctSilencer:8 EarthworksElement EarthworksFill:8 ElectricAppliance:8 ElectricDistributionBoard:8
  ElectricDistributionPoint ElectricFlowStorageDevice:8 ElectricFlowTreatmentDevice:8 ElectricGenerator:8 ElectricMotor:8 ElectricTimeControl:8
  ElectricalElement ElementAssembly:9 EnergyConversionDevice Engine:8 EquipmentElement EvaporativeCooler:8 Evaporator:8 Fan:8 Fastener:8* Filter:8
  FireSuppressionTerminal:8 FlowController FlowFitting FlowInstrument:8 FlowMeter:8 FlowMovingDevice FlowSegment FlowStorageDevice FlowTerminal
  FlowTreatmentDevice Footing:8 FurnishingElement Furniture:8 GeographicElement:8 Geomodel Geoslice GeotechnicalStratum:8 HeatExchanger:8 Humidifier:8
  ImpactProtectionDevice:8 Interceptor:8 JunctionBox:8 Kerb:8 Lamp:8 LightFixture:8 LiquidTerminal:8 MechanicalFastener:10* MedicalDevice:8 Member:8*
  MemberStandardCase:8 MobileTelecommunicationsAppliance:8 MooringDevice:8 MotorConnection:8 NavigationElement:8 Outlet:8 Pavement:8 Pile:8
  PipeFitting:8 PipeSegment:8 Plate:8* PlateStandardCase:8 ProtectiveDevice:8 ProtectiveDeviceTrippingUnit:8 Pump:8 Rail:8 Railing:8 Ramp:8*
  RampFlight:8* ReinforcedSoil:8 ReinforcingBar:12* ReinforcingMesh:17* Roof:8* SanitaryTerminal:8 Sensor:8 ShadingDevice:8 Sign:8 Signal:8 Slab:8
  SlabElementedCase:8 SlabStandardCase:8 SolarDevice:8 SpaceHeater:8 StackTerminal:8 Stair:8* StairFlight:12* SwitchingDevice:8 SystemFurnitureElement:8
  Tank:8 Tendon:9 TendonAnchor:9* TendonConduit:9 TrackElement:8 Transformer:8 TransportElement:8* TubeBundle:8 UnitaryControlElement:8
  UnitaryEquipment:8 Valve:8 Vehicle:8 VibrationDamper:8 VibrationIsolator:8 Wall:8* WallElementedCase:8 WallStandardCase:8* WasteTerminal:8 Window:10*
  WindowStandardCase:10`;
const HIDDEN = `
  ChamferEdgeFeature EarthworksCut:8 OpeningElement:8* OpeningStandardCase:8 ProjectionElement:8* RoundedEdgeFeature SurfaceFeature:8 VirtualElement:8*
  VoidingFeature:8`;
const PRODUCTS = `
  Alignment:7 AlignmentCant AlignmentHorizontal AlignmentSegment AlignmentVertical Annotation:7* DistributionPort:8* Grid:10* LinearElement
  LinearPositioningElement Product Proxy Referent:7 StructuralCurveAction:11 StructuralCurveConnection StructuralCurveMember:7
  StructuralCurveMemberVarying:7 StructuralCurveReaction:9 StructuralLinearAction:11* StructuralLinearActionVarying StructuralPlanarAction:11*
  StructuralPlanarActionVarying StructuralPointAction StructuralPointConnection StructuralPointReaction StructuralSurfaceAction:11
  StructuralSurfaceConnection StructuralSurfaceMember:7 StructuralSurfaceMemberVarying:7 StructuralSurfaceReaction:9`;
const SPATIAL = `
  Bridge:9 BridgePart:10 Building BuildingStorey ExternalSpatialElement:8 Facility FacilityPartCommon:10 MarineFacility:9 MarinePart:10 Railway:9
  RailwayPart:10 Road:9 RoadPart:10 Site Space:9* SpatialZone:8`;
const TYPES = `
  ActuatorType:9 AirTerminalBoxType:9 AirTerminalType:9 AirToAirHeatRecoveryType:9 AlarmType:9 AudioVisualApplianceType:9 BeamType:9 BearingType:9
  BoilerType:9 BuildingElementPartType:9 BuildingElementProxyType:9 BuiltElementType BurnerType:9 CableCarrierFittingType:9 CableCarrierSegmentType:9
  CableFittingType:9 CableSegmentType:9 CaissonFoundationType:9 ChillerType:9 ChimneyType:9 CivilElementType CoilType:9 ColumnType:9
  CommunicationsApplianceType:9 CompressorType:9 CondenserType:9 ConstructionEquipmentResourceType:11 ConstructionMaterialResourceType:11
  ConstructionProductResourceType:11 ControllerType:9 ConveyorSegmentType:9 CooledBeamType:9 CoolingTowerType:9 CourseType:9 CoveringType:9
  CrewResourceType:11 CurtainWallType:9 DamperType:9 DeepFoundationType DiscreteAccessoryType:9* DistributionBoardType:9
  DistributionChamberElementType:9 DistributionElementType DoorStyle DoorType:9 DuctFittingType:9 DuctSegmentType:9 DuctSilencerType:9
  ElectricApplianceType:9 ElectricDistributionBoardType:9 ElectricFlowStorageDeviceType:9 ElectricFlowTreatmentDeviceType:9 ElectricGeneratorType:9
  ElectricHeaterType:9 ElectricMotorType:9 ElectricTimeControlType:9 ElementAssemblyType:9 EngineType:9 EvaporativeCoolerType:9 EvaporatorType:9
  EventType:9 FanType:9 FastenerType:9* FilterType:9 FireSuppressionTerminalType:9 FlowInstrumentType:9 FlowMeterType:9 FootingType:9
  FurnishingElementType FurnitureType:10* GasTerminalType:9 GeographicElementType:9 HeatExchangerType:9 HumidifierType:9 ImpactProtectionDeviceType:9
  InterceptorType:9 JunctionBoxType:9 KerbType:9 LaborResourceType:11 LampType:9 LightFixtureType:9 LiquidTerminalType:9 MechanicalFastenerType:9*
  MedicalDeviceType:9 MemberType:9 MobileTelecommunicationsApplianceType:9 MooringDeviceType:9 MotorConnectionType:9 NavigationElementType:9
  OutletType:9 PavementType:9 PileType:9 PipeFittingType:9 PipeSegmentType:9 PlateType:9 ProcedureType:9 ProtectiveDeviceTrippingUnitType:9
  ProtectiveDeviceType:9 PumpType:9 RailType:9 RailingType:9 RampFlightType:9 RampType:9 ReinforcingBarType:9 ReinforcingMeshType:9 RoofType:9
  SanitaryTerminalType:9 SensorType:9 ShadingDeviceType:9 SignType:9 SignalType:9 SlabType:9 SolarDeviceType:9 SpaceHeaterType:9 SpaceType:9
  SpatialZoneType:9 StackTerminalType:9 StairFlightType:9 StairType:9 SubContractResourceType:11 SwitchingDeviceType:9 SystemFurnitureElementType:9*
  TankType:9 TaskType:9 TendonAnchorType:9 TendonConduitType:9 TendonType:9 TrackElementType:9 TransformerType:9 TransportElementType:9 TubeBundleType:9
  TypeObject TypeProduct UnitaryControlElementType:9 UnitaryEquipmentType:9 ValveType:9 VehicleType:9 VibrationDamperType:9 VibrationIsolatorType:9
  WallType:9 WasteTerminalType:9 WindowStyle WindowType:9`;

/**
 * `element` : un ouvrage ou un équipement ; `hidden` : une ouverture, une saillie, une limite (jamais vérifiées) ; `product` :
 * trame, annotation, axe, port… ; `spatial` : site, bâtiment, niveau, local ; `type` : un type d'élément ; `data` : tout le reste
 * de ce qui est gardé (propriétés, liens, matériaux, unités…).
 */
export type IfcKind = 'element' | 'hidden' | 'product' | 'spatial' | 'type' | 'data';

export interface IfcClass {
  /** L'orthographe officielle : « IfcWall ». */
  name: string;
  kind: IfcKind;
  /** Rang de l'attribut PredefinedType, ou -1. */
  predefined: number;
  /** Vrai si cet attribut n'existe pas en IFC2X3. */
  predefinedSince4: boolean;
}

const DATA = `
  Project Application SIUnit ConversionBasedUnit ConversionBasedUnitWithOffset MeasureWithUnit DerivedUnit DerivedUnitElement UnitAssignment
  ContextDependentUnit MonetaryUnit GeometricRepresentationContext MapConversion MapConversionScaled ProjectedCRS
  RelDefinesByProperties RelDefinesByType RelContainedInSpatialStructure RelAggregates RelNests RelVoidsElement RelFillsElement
  RelAssociatesMaterial RelAssociatesClassification PropertySet ElementQuantity PropertySetDefinitionSet PropertySingleValue
  PropertyEnumeratedValue PropertyListValue PropertyBoundedValue PropertyTableValue PropertyReferenceValue ComplexProperty QuantityLength
  QuantityArea QuantityVolume QuantityCount QuantityWeight QuantityTime QuantityNumber PhysicalComplexQuantity Material MaterialList
  MaterialLayer MaterialLayerWithOffsets MaterialLayerSet MaterialLayerSetUsage MaterialProfile MaterialProfileWithOffsets
  MaterialProfileSet MaterialProfileSetUsage MaterialProfileSetUsageTapering MaterialConstituent MaterialConstituentSet Classification
  ClassificationReference DoorLiningProperties DoorPanelProperties WindowLiningProperties WindowPanelProperties
  PermeableCoveringProperties ReinforcementDefinitionProperties`;

const list = (text: string, kind: IfcKind): IfcClass[] => text.trim().split(/\s+/).map((entry) => {
  const [, name, predefined, since4] = /^(\w+)(?::(\d+)(\*?))?$/.exec(entry)!;
  return { name: `Ifc${name}`, kind, predefined: predefined ? Number(predefined) : -1, predefinedSince4: since4 === '*' };
});

export const IFC_CLASSES: readonly IfcClass[] = [...list(ELEMENTS, 'element'), ...list(HIDDEN, 'hidden'), ...list(PRODUCTS, 'product'), ...list(SPATIAL, 'spatial'), ...list(TYPES, 'type'), ...list(DATA, 'data')];
