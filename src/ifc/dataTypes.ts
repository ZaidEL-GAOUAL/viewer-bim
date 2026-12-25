// Les types qu'une valeur peut avoir dans un IFC (« IFCLABEL('REI 60') »), relevés dans les schémas publics IFC2X3, IFC4 et IFC4X3 :
// ce sont ceux qu'un IDS demande par `dataType`. Un fichier et un IDS les écrivent en capitales ; la table rend l'orthographe officielle.

const NAMES = `
  AbsorbedDoseMeasure AccelerationMeasure AmountOfSubstanceMeasure AngularVelocityMeasure AreaDensityMeasure AreaMeasure Binary Boolean ComplexNumber
  CompoundPlaneAngleMeasure ContextDependentMeasure CountMeasure CurvatureMeasure Date DateTime DescriptiveMeasure DoseEquivalentMeasure Duration
  DynamicViscosityMeasure ElectricCapacitanceMeasure ElectricChargeMeasure ElectricConductanceMeasure ElectricCurrentMeasure ElectricResistanceMeasure
  ElectricVoltageMeasure EnergyMeasure ForceMeasure FrequencyMeasure HeatFluxDensityMeasure HeatingValueMeasure Identifier IlluminanceMeasure
  InductanceMeasure Integer IntegerCountRateMeasure IonConcentrationMeasure IsothermalMoistureCapacityMeasure KinematicViscosityMeasure Label LengthMeasure
  LinearForceMeasure LinearMomentMeasure LinearStiffnessMeasure LinearVelocityMeasure Logical LuminousFluxMeasure LuminousIntensityDistributionMeasure
  LuminousIntensityMeasure MagneticFluxDensityMeasure MagneticFluxMeasure MassDensityMeasure MassFlowRateMeasure MassMeasure MassPerLengthMeasure
  ModulusOfElasticityMeasure ModulusOfLinearSubgradeReactionMeasure ModulusOfRotationalSubgradeReactionMeasure ModulusOfSubgradeReactionMeasure
  MoistureDiffusivityMeasure MolecularWeightMeasure MomentOfInertiaMeasure MonetaryMeasure NonNegativeLengthMeasure NormalisedRatioMeasure NumericMeasure
  PHMeasure ParameterValue PlanarForceMeasure PlaneAngleMeasure PositiveInteger PositiveLengthMeasure PositivePlaneAngleMeasure PositiveRatioMeasure
  PowerMeasure PressureMeasure RadioActivityMeasure RatioMeasure Real RotationalFrequencyMeasure RotationalMassMeasure RotationalStiffnessMeasure
  SectionModulusMeasure SectionalAreaIntegralMeasure ShearModulusMeasure SolidAngleMeasure SoundPowerLevelMeasure SoundPowerMeasure
  SoundPressureLevelMeasure SoundPressureMeasure SpecificHeatCapacityMeasure TemperatureGradientMeasure TemperatureRateOfChangeMeasure Text
  ThermalAdmittanceMeasure ThermalConductivityMeasure ThermalExpansionCoefficientMeasure ThermalResistanceMeasure ThermalTransmittanceMeasure
  ThermodynamicTemperatureMeasure Time TimeMeasure TimeStamp TorqueMeasure URIReference VaporPermeabilityMeasure VolumeMeasure VolumetricFlowRateMeasure
  WarpingConstantMeasure WarpingMomentMeasure`;
const OFFICIAL = new Map(NAMES.trim().split(/\s+/).map((name) => [`IFC${name.toUpperCase()}`, `Ifc${name}`]));

/** Les types courants, en clair. */
const PLAIN_WORDS: Readonly<Record<string, string>> = {
  IFCLABEL: 'texte court', IFCTEXT: 'texte long', IFCIDENTIFIER: 'identifiant', IFCBOOLEAN: 'oui ou non', IFCLOGICAL: 'oui, non ou inconnu', IFCINTEGER: 'nombre entier', IFCREAL: 'nombre décimal',
  IFCCOUNTMEASURE: 'nombre d’objets', IFCLENGTHMEASURE: 'longueur', IFCPOSITIVELENGTHMEASURE: 'longueur positive', IFCAREAMEASURE: 'surface', IFCVOLUMEMEASURE: 'volume', IFCMASSMEASURE: 'masse',
  IFCPLANEANGLEMEASURE: 'angle', IFCRATIOMEASURE: 'rapport', IFCDATE: 'date', IFCDATETIME: 'date et heure', IFCDURATION: 'durée', IFCTIMEMEASURE: 'durée', IFCMONETARYMEASURE: 'montant',
};

/** Vrai si une valeur d'IFC peut avoir ce type. */
export const isValueType = (type: string): boolean => OFFICIAL.has(type.toUpperCase());

/** « IFCLABEL » → « IfcLabel (texte court) » ; un nom inconnu est rendu tel quel. */
export function typeText(type: string): string {
  const words = PLAIN_WORDS[type.toUpperCase()];
  return (OFFICIAL.get(type.toUpperCase()) ?? type) + (words ? ` (${words})` : '');
}
